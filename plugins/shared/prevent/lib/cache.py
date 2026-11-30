"""Per-table session cache backed by temp files.

All state lives under /tmp/mc_prevent_*. No external dependencies.
Cleans up naturally on reboot.

Impact check gate uses three states:
  absent -> injected (instruction sent, waiting for completion)
  injected -> verified (MC_IMPACT_CHECK_COMPLETE marker found in transcript)
"""
import hashlib
import io
import json
import os
import re
import stat
import time

CACHE_DIR = "/tmp"
_FILE_PERMISSIONS = 0o600  # Owner read/write only
_SESSION_ID_RE = re.compile(r"^[a-zA-Z0-9_-]+$")
IC_PREFIX = "mc_prevent_ic_"
MG_PREFIX = "mc_prevent_mg_"
TURN_PREFIX = "mc_prevent_turn_"
PENDING_PREFIX = "mc_prevent_pending_"
DBT_CONFIG_PREFIX = "mc_prevent_dbt_config_"
COMMITCP_PREFIX = "mc_prevent_commitcp_"
HEAD_PREFIX = "mc_prevent_head_"
BAYES_OFFERED_PREFIX = "mc_prevent_bayes_offered_"
PATCH_PREFIX = "mc_prevent_patch_"
CLEANUP_MARKER = "mc_prevent_last_cleanup"

ALL_PREFIXES = (
    IC_PREFIX, MG_PREFIX, TURN_PREFIX, PENDING_PREFIX, DBT_CONFIG_PREFIX,
    COMMITCP_PREFIX, HEAD_PREFIX, BAYES_OFFERED_PREFIX, PATCH_PREFIX,
)
STALE_THRESHOLD_SECONDS = 6 * 3600  # 6 hours — covers long sessions, cleans between days

# dbt_project.yml defaults per https://docs.getdbt.com/reference/project-configs
DBT_DEFAULT_PATHS = {
    "model-paths": ["models"],
    "macro-paths": ["macros"],
    "snapshot-paths": ["snapshots"],
    "seed-paths": ["seeds"],
    "analysis-paths": ["analyses"],
}


def _write_secure(path: str, content: str) -> None:
    """Write content to path and restrict permissions to owner-only."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, _FILE_PERMISSIONS)
    try:
        os.write(fd, content.encode())
    finally:
        os.close(fd)


def _append_secure(path: str, content: str) -> None:
    """Append content to path, creating with restricted permissions if needed."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, _FILE_PERMISSIONS)
    try:
        os.write(fd, content.encode())
    finally:
        os.close(fd)


def _validate_session_id(session_id: str) -> str:
    """Validate session_id is alphanumeric with dashes/underscores only."""
    if not _SESSION_ID_RE.match(session_id):
        raise ValueError(f"Invalid session_id: {session_id!r}")
    return session_id


def is_valid_session_id(session_id) -> bool:
    return isinstance(session_id, str) and bool(_SESSION_ID_RE.match(session_id))


def _safe_table_component(table_name: str) -> str:
    """Neutralize anything in a table name that could traverse out of CACHE_DIR
    when embedded in a temp filename.

    dbt names are normally [A-Za-z0-9_]; the 'macro:' prefix keeps its colon.
    Path separators and other unexpected characters become '_', and any '..'
    sequence is collapsed so the name can never escape CACHE_DIR. A no-op for
    ordinary table names.
    """
    cleaned = re.sub(r"[^A-Za-z0-9_.:-]", "_", table_name)
    return re.sub(r"\.\.+", "_", cleaned)


def _w4_path(session_id: str, table_name: str) -> str:
    return os.path.join(CACHE_DIR, f"{IC_PREFIX}{_validate_session_id(session_id)}_{_safe_table_component(table_name)}")


def _turn_path(session_id: str) -> str:
    return os.path.join(CACHE_DIR, f"{TURN_PREFIX}{_validate_session_id(session_id)}")


def _pending_path(session_id: str) -> str:
    return os.path.join(CACHE_DIR, f"{PENDING_PREFIX}{_validate_session_id(session_id)}")


def _patch_record_path(session_id: str, call_id: str) -> str:
    # Hash the pair: tool-call IDs come from the client and aren't validated like session IDs.
    key = hashlib.sha256(f"{_validate_session_id(session_id)}\0{call_id}".encode()).hexdigest()
    return os.path.join(CACHE_DIR, f"{PATCH_PREFIX}{key}")


# --- Per-call patch record (pre-edit → post-edit) ---

def save_patch_record(session_id: str, call_id: str, paths: list[str]) -> None:
    """Keep a tool call's paths for its PostToolUse. Swept as stale if no post event comes."""
    _write_secure(_patch_record_path(session_id, call_id), json.dumps(paths))


def pop_patch_record(session_id: str, call_id: str) -> list[str] | None:
    """The paths saved for this call, removing the record; None when there is none."""
    path = _patch_record_path(session_id, call_id)
    try:
        with open(path, "r") as f:
            data = json.load(f)
    except FileNotFoundError:
        return None
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    return [p for p in data if isinstance(p, str)] if isinstance(data, list) else None


# --- Impact check three-state marker ---

def get_impact_check_state(session_id: str, table_name: str) -> str | None:
    """Returns None, 'injected', or 'verified'."""
    path = _w4_path(session_id, table_name)
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r") as f:
            data = json.load(f)
        return data.get("state")
    except (json.JSONDecodeError, OSError):
        return None


def has_verified_impact_check(session_id: str) -> bool:
    """Whether any table's impact check is verified in this session.

    Session IDs may contain underscores, so another session whose ID extends
    this one can match the file prefix. That only costs a missed shortcut.
    """
    prefix = f"{IC_PREFIX}{_validate_session_id(session_id)}_"
    try:
        names = [n for n in os.listdir(CACHE_DIR) if n.startswith(prefix)]
    except OSError:
        return False
    for name in names:
        try:
            with open(os.path.join(CACHE_DIR, name), "r") as f:
                if json.load(f).get("state") == "verified":
                    return True
        except (json.JSONDecodeError, OSError, AttributeError):
            continue
    return False


def mark_impact_check_injected(session_id: str, table_name: str) -> None:
    path = _w4_path(session_id, table_name)
    _write_secure(path, json.dumps({"state": "injected", "timestamp": time.time()}))


def mark_impact_check_verified(session_id: str, table_name: str) -> None:
    path = _w4_path(session_id, table_name)
    # Preserve timestamp from injection
    timestamp = time.time()
    try:
        with open(path, "r") as f:
            data = json.load(f)
            timestamp = data.get("timestamp", timestamp)
    except (json.JSONDecodeError, OSError):
        pass
    _write_secure(path, json.dumps({"state": "verified", "timestamp": timestamp}))


def get_impact_check_age_seconds(session_id: str, table_name: str) -> float:
    path = _w4_path(session_id, table_name)
    try:
        with open(path, "r") as f:
            data = json.load(f)
        return time.time() - data.get("timestamp", time.time())
    except (json.JSONDecodeError, OSError):
        return 0.0


# --- Monitor coverage gap marker ---

def _mg_path(session_id: str, table_name: str) -> str:
    return os.path.join(CACHE_DIR, f"{MG_PREFIX}{_validate_session_id(session_id)}_{_safe_table_component(table_name)}")


def has_monitor_gap(session_id: str, table_name: str) -> bool:
    return os.path.exists(_mg_path(session_id, table_name))


def mark_monitor_gap(session_id: str, table_name: str) -> None:
    _write_secure(_mg_path(session_id, table_name), str(time.time()))


def clear_monitor_gap(session_id: str, table_name: str) -> None:
    """Remove the monitor-gap marker for a table.

    Called by hooks after the coverage prompt has been delivered to the user
    so that subsequent post-edit / pre-commit prompts don't re-nag for the
    same gap. A fresh W2 run will re-emit MC_MONITOR_GAP if the gap persists.
    """
    path = _mg_path(session_id, table_name)
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


# --- Turn-level edit accumulator ---

def get_edited_tables(session_id: str) -> list[str]:
    path = _turn_path(session_id)
    if not os.path.exists(path):
        return []
    try:
        with open(path, "r") as f:
            tables = [line.strip() for line in f if line.strip()]
        return list(dict.fromkeys(tables))  # deduplicate, preserve order
    except OSError:
        return []


def add_edited_table(session_id: str, table_name: str) -> None:
    existing = get_edited_tables(session_id)
    if table_name in existing:
        return
    path = _turn_path(session_id)
    _append_secure(path, table_name + "\n")


def remove_edited_tables(session_id: str, table_names) -> None:
    """Drop these tables from the turn's edited tables, keeping the rest in order."""
    remaining = [t for t in get_edited_tables(session_id) if t not in set(table_names)]
    if remaining:
        _write_secure(_turn_path(session_id), "".join(t + "\n" for t in remaining))
    else:
        clear_edited_tables(session_id)


def clear_edited_tables(session_id: str) -> None:
    path = _turn_path(session_id)
    if os.path.exists(path):
        os.remove(path)


# --- Pre-commit checkpoint claims ---

_DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")


def claim_commit_checkpoint(session_id: str, digest: str) -> bool:
    """Record that the checkpoint for this staged change was shown in this session.

    Returns True only for the first caller: the file is created exclusively, so
    concurrent attempts can't both claim it. digest is a sha256 hex string, so the
    `<session>_<digest>` file name can't be confused with another pair.
    """
    if not _DIGEST_RE.match(digest):
        raise ValueError(f"Invalid digest: {digest!r}")
    path = os.path.join(CACHE_DIR, f"{COMMITCP_PREFIX}{_validate_session_id(session_id)}_{digest}")
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, _FILE_PERMISSIONS)
    except FileExistsError:
        return False
    os.close(fd)
    return True


# --- Pending validation ---

def move_to_pending_validation(session_id: str) -> None:
    tables = get_edited_tables(session_id)
    if tables:
        existing = get_pending_validation_tables(session_id)
        merged = list(dict.fromkeys(existing + tables))  # deduplicate, preserve order
        path = _pending_path(session_id)
        _write_secure(path, "".join(t + "\n" for t in merged))
    clear_edited_tables(session_id)


def get_pending_validation_tables(session_id: str) -> list[str]:
    path = _pending_path(session_id)
    if not os.path.exists(path):
        return []
    try:
        with open(path, "r") as f:
            return [line.strip() for line in f if line.strip()]
    except OSError:
        return []


def clear_pending_validation(session_id: str) -> None:
    path = _pending_path(session_id)
    if os.path.exists(path):
        os.remove(path)


# --- HEAD snapshot (taken before `git commit`, read after it) ---

def _head_path(session_id: str) -> str:
    return os.path.join(CACHE_DIR, f"{HEAD_PREFIX}{_validate_session_id(session_id)}")


def save_head_snapshot(session_id: str, cwd: str, sha: str) -> None:
    """Remember where HEAD was before a commit, and the directory it ran in.

    ``sha`` is empty when the repo has no commits yet.
    """
    _write_secure(_head_path(session_id), json.dumps({"cwd": cwd, "sha": sha}))


def get_head_snapshot(session_id: str) -> dict | None:
    try:
        with open(_head_path(session_id), "r") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError):
        return None
    if not isinstance(data, dict) or "cwd" not in data or "sha" not in data:
        return None
    return data


def clear_head_snapshot(session_id: str) -> None:
    try:
        os.remove(_head_path(session_id))
    except FileNotFoundError:
        pass


# --- Bayes follow-up offer ---

def _bayes_offered_path(session_id: str) -> str:
    return os.path.join(CACHE_DIR, f"{BAYES_OFFERED_PREFIX}{_validate_session_id(session_id)}")


def get_bayes_offered_tables(session_id: str) -> list[str]:
    """Tables the Bayes follow-up was already offered for in this session."""
    try:
        with open(_bayes_offered_path(session_id), "r") as f:
            return [line.strip() for line in f if line.strip()]
    except OSError:
        return []


def add_bayes_offered_tables(session_id: str, tables: list[str]) -> None:
    merged = list(dict.fromkeys(get_bayes_offered_tables(session_id) + tables))
    _write_secure(_bayes_offered_path(session_id), "".join(t + "\n" for t in merged))


# --- dbt project config cache ---

def find_dbt_project_ymls(file_path: str) -> list[str]:
    """Every dbt_project.yml above file_path, nearest first.

    Only regular files count (os.path.isfile follows symlinks): a directory or FIFO
    with that name is not a project, and reading a FIFO would block.
    """
    found = []
    directory = os.path.dirname(os.path.abspath(file_path))
    while True:
        candidate = os.path.join(directory, "dbt_project.yml")
        if os.path.isfile(candidate):
            found.append(candidate)
        parent = os.path.dirname(directory)
        if parent == directory:
            return found
        directory = parent


def _dbt_config_cache_path(project_yml_path: str) -> str:
    """Stable cache path for a given dbt_project.yml location."""
    key = hashlib.md5(project_yml_path.encode()).hexdigest()[:12]
    return os.path.join(CACHE_DIR, f"{DBT_CONFIG_PREFIX}{key}")


def _read_regular_file(path: str) -> str:
    """The text of path, opened without blocking and read only if the opened file is a
    regular one: a FIFO swapped in after discovery would otherwise block the hook."""
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"not a regular file: {path}")
        with os.fdopen(fd, "rb") as f:
            fd = -1
            data = f.read()
    finally:
        if fd >= 0:
            os.close(fd)
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as e:
        raise OSError(f"not UTF-8: {path}") from e


def _parse_dbt_project_paths(project_yml_path: str) -> dict:
    """Parse path configs from dbt_project.yml without importing PyYAML.

    Only extracts top-level keys like 'model-paths: [...]'. Handles both
    YAML list syntax forms:
      model-paths: ['models', 'other']
      model-paths:
        - models
        - other

    Raises OSError if the file can't be read as a regular UTF-8 file, so a
    failed read is never taken for a project with default paths.
    """
    result = {}
    # Split as text-mode open() did: on \n, \r\n and \r only. str.splitlines() would
    # also split on U+2028 and others inside a quoted value and read it as a key.
    lines = io.StringIO(_read_regular_file(project_yml_path), newline=None)

    current_key = None
    for line in lines:
        stripped = line.strip()
        # Check for inline list: key: ['a', 'b'] or key: [a, b]
        for key in DBT_DEFAULT_PATHS:
            if stripped.startswith(f"{key}:"):
                value_part = stripped[len(key) + 1:].strip()
                if value_part.startswith("["):
                    # Inline list — parse items between [ ]
                    inner = value_part.strip("[]")
                    items = [
                        item.strip().strip("'\"")
                        for item in inner.split(",")
                        if item.strip()
                    ]
                    if items:
                        result[key] = items
                    current_key = None
                elif not value_part or value_part == "":
                    # Block list follows on next lines
                    current_key = key
                    result[key] = []
                break
        else:
            # Check for block list continuation: - item
            if current_key and stripped.startswith("- "):
                item = stripped[2:].strip().strip("'\"")
                if item:
                    result.setdefault(current_key, []).append(item)
            elif current_key and not stripped.startswith("#") and stripped:
                # Non-list, non-comment line — end of block list
                current_key = None

    return result


def nearest_dbt_project(file_path: str) -> tuple[str | None, dict]:
    """The folder of the nearest dbt_project.yml above file_path (None when there is none)
    and the paths it configures, with defaults for the rest.

    Defaults also apply when the file can't be read: the project is still there, it just
    can't say which folders it uses.
    """
    project_ymls = find_dbt_project_ymls(file_path)
    if not project_ymls:
        return None, dict(DBT_DEFAULT_PATHS)
    project_dir = os.path.dirname(project_ymls[0])
    try:
        return project_dir, get_dbt_project_paths(project_ymls[0])
    except OSError:
        return project_dir, dict(DBT_DEFAULT_PATHS)


def get_dbt_project_paths(project_yml: str) -> dict:
    """Get the paths one dbt_project.yml configures, with defaults for the rest.

    Returns dict with keys: model-paths, macro-paths, snapshot-paths,
    seed-paths, analysis-paths. Uses cached result if dbt_project.yml
    hasn't changed (same mtime). Raises OSError if the file can't be read, and
    caches nothing then.
    """
    cache_path = _dbt_config_cache_path(project_yml)
    mtime = os.path.getmtime(project_yml)

    # Check cache
    if os.path.exists(cache_path):
        try:
            with open(cache_path, "r") as f:
                cached = json.load(f)
            if cached.get("mtime") == mtime:
                return cached.get("paths", dict(DBT_DEFAULT_PATHS))
        except (json.JSONDecodeError, OSError):
            pass

    # Parse and cache
    parsed = _parse_dbt_project_paths(project_yml)
    paths = dict(DBT_DEFAULT_PATHS)
    paths.update(parsed)

    try:
        _write_secure(cache_path, json.dumps({"mtime": mtime, "paths": paths}))
    except OSError:
        pass

    return paths


# --- Lazy cleanup ---

def cleanup_stale_cache() -> None:
    """Remove mc_prevent_* files older than STALE_THRESHOLD_SECONDS.

    Runs at most once per hour (tracked via CLEANUP_MARKER file).
    Call from any hook — it short-circuits quickly if cleanup ran recently.
    """
    marker_path = os.path.join(CACHE_DIR, CLEANUP_MARKER)
    now = time.time()

    # Check if cleanup ran recently (within 1 hour)
    if os.path.exists(marker_path):
        try:
            marker_mtime = os.path.getmtime(marker_path)
            if now - marker_mtime < 3600:
                return
        except OSError:
            pass

    # Touch marker first to prevent concurrent cleanup
    try:
        _write_secure(marker_path, str(now))
    except OSError:
        return

    # Scan /tmp for our files and remove stale ones.
    # Also sweep orphaned mc_safe_change_* files left from the pre-rename plugin.
    _LEGACY_PREFIX = "mc_safe_change_"
    try:
        for filename in os.listdir(CACHE_DIR):
            if not (any(filename.startswith(prefix) for prefix in ALL_PREFIXES)
                    or filename.startswith(_LEGACY_PREFIX)):
                continue
            filepath = os.path.join(CACHE_DIR, filename)
            try:
                file_mtime = os.path.getmtime(filepath)
                if now - file_mtime > STALE_THRESHOLD_SECONDS:
                    os.remove(filepath)
            except OSError:
                continue
    except OSError:
        pass
