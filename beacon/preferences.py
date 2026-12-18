"""Local display and capture defaults, separate from survey documents."""
import json

from . import updates, workspace

# First option is the default for a new installation.
_OPTIONS = {
    "theme": ("midnight", "daylight", "dusk"),
    "band": ("auto", "2.4", "5", "6"),
    "minRssi": (None, -90, -85, -80, -75, -70, -67, -65, -60, -55, -50),
    "duration": (10, 5, 15, 30),
}


def _path():
    return updates.preference().with_name("preferences.json")


def _validate(values):
    if not isinstance(values, dict) or values.keys() != _OPTIONS.keys():
        raise ValueError("Expected a complete set of Beacon preferences.")
    for key, options in _OPTIONS.items():
        value = values[key]
        if not any(type(value) is type(choice) and value == choice for choice in options):
            raise ValueError(f"Invalid Beacon preference for {key}.")
    return values.copy()


def load() -> dict:
    """Return fresh defaults on first use or if the local file cannot be read."""
    try:
        with _path().open("rb") as stream:
            data = stream.read(4097)
        if len(data) <= 4096:
            return _validate(json.loads(data))
    except (OSError, ValueError, KeyError, RecursionError):
        pass
    return {key: options[0] for key, options in _OPTIONS.items()}


def save(values) -> dict:
    """Validate all preferences before replacing the previous settings."""
    checked = _validate(values)
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    workspace.atomic(path, json.dumps(checked).encode("utf-8"))
    return checked
