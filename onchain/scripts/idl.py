"""Assemble Anchor's idl-build test output without requiring a wallet or CLI."""
import json
import re
import sys
from pathlib import Path


def assemble(raw):
    log = raw.decode("utf-16" if raw.startswith(b"\xff\xfe") else "utf-8", errors="replace")

    def section(name):
        start, end = f"--- IDL begin {name} ---", f"--- IDL end {name} ---"
        if log.count(start) != 1 or log.count(end) != 1:
            raise ValueError(f"Missing or ambiguous Anchor section {name}")
        content = log.split(start)[1].split(end)[0]
        return json.loads(re.sub(r'"wickwar::state::(\w+)"', r'"\1"', content))

    idl = section("program")
    idl["address"] = section("address").strip('"')
    idl["errors"] = section("errors")
    event = section("event")
    idl["events"] = [event["event"]]
    idl["types"].extend(event["types"])
    if idl["address"] != "B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ":
        raise ValueError("Unexpected program")
    if {a["name"] for a in idl["accounts"]} != {"Room", "Choice", "League", "Pair", "Player"}:
        raise ValueError("Unexpected account definitions")
    if event["event"]["name"] != "MatchSettled":
        raise ValueError("Unexpected event")
    return idl


if __name__ == "__main__":
    idl = assemble(Path(sys.argv[1]).read_bytes())
    Path(sys.argv[2]).write_text(json.dumps(idl, indent=2) + "\n", encoding="utf-8")
