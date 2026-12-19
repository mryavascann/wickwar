"""Offline checks for the Anchor build log exported by wsl-build.sh."""
import json
import unittest
from idl import assemble


class IdlTest(unittest.TestCase):
    def test_player_and_event(self):
        event = {"name": "wickwar::state::MatchSettled", "discriminator": list(range(8))}
        accounts = [{"name": "wickwar::state::" + name}
                    for name in ("Room", "Choice", "Pair", "League", "Player")]
        sections = {
            "address": "B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ",
            "program": {"accounts": accounts, "types": accounts},
            "errors": [],
            "event": {"event": event, "types": [{"name": event["name"]}]},
        }
        log = "".join(f"--- IDL begin {name} ---\n{json.dumps(data)}\n--- IDL end {name} ---\n"
                      for name, data in sections.items())
        for encoding in ("utf-16", "utf-8"):
            idl = assemble(log.encode(encoding))
            self.assertIn({"name": "Player"}, idl["accounts"])
            self.assertIn({"name": "MatchSettled"}, idl["types"])
            self.assertEqual(idl["events"], [{**event, "name": "MatchSettled"}])


if __name__ == "__main__":
    unittest.main()
