"""Unit and integration tests for the cross-platform agent-team template repository."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[1]


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TemplateHygieneTests(unittest.TestCase):
    def test_no_personal_or_secret_leaks(self):
        # Construct tokens dynamically so this test file stays clean too.
        forbidden = [
            ("sa" + "eed").lower(),
            ("ebi" + "naa").lower(),
            ("c:\\" + "users\\").lower(),
        ]
        secret_patterns = [
            re.compile(("sk-" + "ant-") + r"[a-zA-Z0-9_-]{12,}"),
            re.compile(("nv" + "api-") + r"[a-zA-Z0-9_-]{12,}"),
        ]
        skip_parts = {"node_modules", ".git", "__pycache__"}
        # Everything git would publish: tracked files plus new files that aren't ignored. Ignored local
        # folders (.agents/plans, build output) never leave the machine. Without git, scan the tree.
        try:
            listed = subprocess.run(["git", "-C", str(REPO_ROOT), "ls-files", "-co", "--exclude-standard", "-z"],
                                    capture_output=True, check=True, timeout=60).stdout.decode("utf-8").split("\0")
            paths = [REPO_ROOT / p for p in listed if p]
        except (OSError, subprocess.SubprocessError):
            paths = list(REPO_ROOT.rglob("*"))
        for path in paths:
            if any(p in skip_parts for p in path.parts) or not path.is_file():
                continue
            if path.resolve() == Path(__file__).resolve():
                continue
            raw = path.read_text(encoding="utf-8", errors="ignore")
            text = raw.lower()
            for token in forbidden:
                self.assertNotIn(token, text, f"Found forbidden token {token!r} in {path}")
            for pat in secret_patterns:
                self.assertIsNone(pat.search(raw), f"Found potential secret matching {pat.pattern!r} in {path}")


class AdvisorRoutingTests(unittest.TestCase):
    def setUp(self):
        import os
        self.adv = load_module("tmpl_advisor", REPO_ROOT / "skills/team/scripts/advisor.py")
        self._tmp = tempfile.TemporaryDirectory()
        self.dispatch_log = Path(self._tmp.name) / "dispatches.jsonl"
        self.models_file = Path(self._tmp.name) / "models.json"
        self._env = {k: os.environ.get(k) for k in ("TEAM_DISPATCH_LOG", "CLAUDE_CODE_SESSION_ID", "T3CODE_THREAD_ID",
                                                    "TEAM_MODELS_FILE", "TEAM_CODEX_MODEL", "TEAM_OPENCODE_MODEL",
                                                    "TEAM_NVIDIA_MODEL", "TEAM_EXHAUSTED_FILE")}
        self.exhausted = Path(self._tmp.name) / "exhausted.json"
        os.environ["TEAM_EXHAUSTED_FILE"] = str(self.exhausted)  # never touch the user's real state
        os.environ["TEAM_DISPATCH_LOG"] = str(self.dispatch_log)
        os.environ["TEAM_MODELS_FILE"] = str(self.models_file)  # never read the user's real registry
        for k in ("TEAM_CODEX_MODEL", "TEAM_OPENCODE_MODEL", "TEAM_NVIDIA_MODEL"):
            os.environ.pop(k, None)

    def tearDown(self):
        import os
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self._tmp.cleanup()

    def test_dispatch_log_records_each_attempt_without_content(self):
        import os
        os.environ["CLAUDE_CODE_SESSION_ID"] = "sess-1"
        os.environ["T3CODE_THREAD_ID"] = "bad id; rm"
        rc, _, _, _ = self._run_case("qa", "antigravity", responses={"opencode": (502, "", "bad gateway")})
        self.assertEqual(rc, 0)
        rows = [json.loads(l) for l in self.dispatch_log.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([(r["provider"], r["outcome"]) for r in rows], [("opencode", "error"), ("claude", "success")])
        self.assertEqual(rows[0]["parents"], {"claude": "sess-1"})
        self.assertEqual(rows[1]["model"], "sonnet")
        self.assertTrue(all(r["role"] == "qa" and r["coordinator"] == "antigravity" and r["start"] <= r["end"] for r in rows))
        self.assertNotIn("brief", self.dispatch_log.read_text(encoding="utf-8"))
        os.environ["TEAM_DISPATCH_LOG"] = "off"
        self._run_case("qa", "antigravity")
        self.assertEqual(len(self.dispatch_log.read_text(encoding="utf-8").splitlines()), 2)

    def _run_case(self, role, coordinator, provider="auto", ticket="PROJ-42", small=False,
                  coordinator_exhausted=False, responses=None, skill_prefix="team-"):
        calls, prompts, paid_calls = [], [], []
        responses = responses or {}
        self.exhausted.unlink(missing_ok=True)  # each case starts with every provider usable
        orig_consult = self.adv.consult

        class FakePaid:
            @staticmethod
            def fallback(prompt, t):
                paid_calls.append(t)
                return 0

        import sys
        orig_paid = sys.modules.get("paid")
        sys.modules["paid"] = FakePaid
        self.adv.consult = lambda p, m, pr: (calls.append((p, m)) or prompts.append(pr) or responses.get(p, (0, "ok", "")))
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                rc = self.adv.route(
                    role, "brief", coordinator,
                    provider=provider, ticket=ticket,
                    coordinator_exhausted=coordinator_exhausted,
                    small=small, skill_prefix=skill_prefix,
                )
            return rc, calls, prompts, paid_calls
        finally:
            self.adv.consult = orig_consult
            if orig_paid is None:
                sys.modules.pop("paid", None)
            else:
                sys.modules["paid"] = orig_paid

    def test_models_json_overrides_role_chains_and_dry_run_makes_no_calls(self):
        self.models_file.write_text(json.dumps({
            "roles": {"review": [{"provider": "gemini", "model": "gemini-4-carbon-high"},
                                 {"provider": "codex", "model": None}]},
            "codex_model": "my-codex-model",
            "opencode_model": "my/nvidia-model",
        }), encoding="utf-8")
        _, calls, _, _ = self._run_case("review", "claude", responses={"antigravity": (1, "", "boom")})
        self.assertEqual(calls, [("antigravity", "gemini-4-carbon-high")])
        _, calls, _, _ = self._run_case("review", "antigravity")
        self.assertEqual(calls, [("codex", "my-codex-model")])
        _, calls, _, _ = self._run_case("qa", "claude")
        self.assertEqual(calls, [("opencode", "my/nvidia-model")])

        out, called = io.StringIO(), []
        orig = self.adv.consult
        self.adv.consult = lambda *a: called.append(a) or (0, "ok", "")
        try:
            with contextlib.redirect_stdout(out):
                rc = self.adv.main(["qa", "--coordinator", "claude", "--dry-run"])
        finally:
            self.adv.consult = orig
        self.assertEqual((rc, called), (0, []))
        lines = out.getvalue().splitlines()
        self.assertIn("models.json", lines[0])
        self.assertEqual([l.strip() for l in lines[1:]],
                         ["1. opencode nvidia/my/nvidia-model", "2. antigravity gemini-4-hydrogen-low",
                          "3. codex my-codex-model"])

        self.models_file.write_text(json.dumps({"roles": {"review": [{"provider": "nope", "model": "x"}]}}),
                                    encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(self.adv.role_candidates("review"), list(self.adv.roles["review"][0]))
        self.assertIn("invalid entry", err.getvalue())
        self.models_file.write_text("{not json", encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.adv.role_candidates("review"), list(self.adv.roles["review"][0]))

    def test_routing_json_matches_plan_and_respects_allowed_roles(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = self.adv.main(["--routing-json"], allowed_roles=("qa", "research"),
                               skill_map={"qa": "qa", "research": "scout"}, default_skill_prefix="acme-")
        data = json.loads(out.getvalue())
        self.assertEqual(rc, 0)
        self.assertEqual(sorted(data["roles"]), ["qa", "research"])
        self.assertEqual(data["roles"]["qa"]["skill"], "acme-qa")
        self.assertEqual(data["roles"]["qa"]["light"], "always")
        self.assertEqual(data["roles"]["research"]["light"], "small")
        self.assertIsNone(data["roles"]["qa"]["plans"]["claude"]["small"])
        for coord in self.adv.PROVIDERS:
            self.assertEqual([tuple(x) for x in data["roles"]["research"]["plans"][coord]["small"]],
                             self.adv.plan_candidates("research", coord, small=True))
        self.assertNotIn("claude", [p for p, _ in data["roles"]["qa"]["plans"]["claude"]["normal"]])
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                self.adv.main(["--coordinator", "claude"])

    def test_custom_roles_and_small_task_settings_from_models_json(self):
        skills = Path(self._tmp.name) / "skills"
        (skills / "my-security-review").mkdir(parents=True)
        (skills / "my-security-review" / "SKILL.md").write_text(
            "---\nname: my-security-review\ndescription: x\n---\nCheck for injection.", encoding="utf-8")
        self.models_file.write_text(json.dumps({
            "opencode_provider": "openrouter",
            "opencode_model": "qwen/qwen3-coder",
            "custom_roles": {"security": {"skill": "my-security-review", "task": "Find security issues."},
                             "review": {"skill": "evil", "task": "built-in names can't be replaced"},
                             "bad name!": {"skill": "x"}},
            "roles": {"security": [{"provider": "codex", "model": None}, {"provider": "claude", "model": "opus"}]},
            "role_options": {"security": {"small": "small", "small_chain": [{"provider": "opencode", "model": None},
                                                                             {"provider": "claude", "model": "haiku"}]},
                             "research": {"small": "never"}, "qa": {"small": "never"}},
        }), encoding="utf-8")
        self.assertEqual(self.adv.all_roles()[-1], "security")
        self.assertNotIn("bad name!", self.adv.all_roles())
        self.assertEqual(self.adv.role_skill_dir("review"), "team-reviewer")
        self.assertEqual(self.adv.plan_candidates("security", "antigravity"), [("codex", self.adv.codex_model()), ("claude", "opus")])
        self.assertEqual(self.adv.plan_candidates("security", "codex", small=True),
                         [("opencode", "qwen/qwen3-coder"), ("claude", "haiku")])
        self.assertEqual(self.adv.plan_candidates("research", "antigravity", small=True), [("claude", "sonnet"), ("codex", self.adv.codex_model())])
        self.assertEqual(self.adv.plan_candidates("qa", "antigravity")[0][0], "claude")

        calls, prompts = [], []
        orig = self.adv.consult
        self.adv.consult = lambda p, m, pr: calls.append((p, m)) or prompts.append(pr) or (0, "ok", "")
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                rc = self.adv.route("security", "brief", "codex", small=True, skills_dir=str(skills))
        finally:
            self.adv.consult = orig
        self.assertEqual((rc, calls), (0, [("opencode", "qwen/qwen3-coder")]))
        self.assertIn("Check for injection.", prompts[0])
        self.assertIn("Find security issues.", prompts[0])
        rows = [json.loads(l) for l in self.dispatch_log.read_text(encoding="utf-8").splitlines()]
        self.assertEqual((rows[-1]["role"], rows[-1]["model"]), ("security", "openrouter/qwen/qwen3-coder"))

        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            self.adv.main(["--routing-json"])
        data = json.loads(out.getvalue())
        self.assertEqual(data["opencode_provider"], "openrouter")
        sec = data["roles"]["security"]
        self.assertEqual((sec["custom"], sec["skill"], sec["light"], sec["light_default"]), (True, "my-security-review", "small", None))
        self.assertEqual(sec["small_chain"], [["opencode", None], ["claude", "haiku"]])
        self.assertIsNone(data["roles"]["research"]["light"])
        # A custom role is a valid CLI choice, also next to a project's allowed_roles.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.adv.main(["security", "--coordinator", "claude", "--dry-run"], allowed_roles=("qa",)), 0)

    def test_reset_time_parsing_and_clamping(self):
        from datetime import datetime, timezone

        now = datetime(2026, 3, 10, 12, 0).timestamp()
        parse = lambda text: self.adv.parse_reset(text, now)
        clock = lambda *a: datetime(2026, 3, *a).timestamp()
        self.assertEqual(parse("usage limit reached; resets at 5pm"), clock(10, 17, 0))
        self.assertEqual(parse("limit reset at 17:30"), clock(10, 17, 30))
        self.assertEqual(parse("You've hit your limit \u00b7 resets 3am (Europe/Paris)"), clock(11, 3, 0))
        self.assertEqual(parse("resets at 9:15"), clock(11, 9, 15))
        for text, seconds in (("try again in 2h 30m", 9000), ("try again in 45 minutes", 2700),
                              ("Try again in 3 hours.", 10800), ("resets in 4h23m12s", 15792),
                              ("retry after 120 seconds", 120), ("Retry-After: 120", 120),
                              ("try again in 1 day 2 hours", 93600),
                              ("retry after 5 seconds", 60), ("try again in 30 days", 7 * 86400)):
            with self.subTest(text=text):
                self.assertEqual(parse(text), now + seconds)
        at = datetime(2026, 3, 10, 18, 0, tzinfo=timezone.utc).timestamp() + 3 * 86400
        self.assertEqual(parse("quota resets 2026-03-13T18:00:00Z"), at)
        self.assertEqual(parse(f"usage reset {int(at)}"), at)
        self.assertEqual(parse(f"Claude AI usage limit reached|{int(at)}"), at)
        for text in ("usage limit reached", "resets 5 times a day", "log 2026-03-13T18:00:00Z: rate limit"):
            with self.subTest(text=text):
                self.assertIsNone(parse(text))

    def test_more_reset_time_forms(self):
        from datetime import datetime

        now = datetime(2026, 3, 10, 12, 0).timestamp()
        clock = lambda *a: datetime(2026, 3, *a).timestamp()
        cases = (("try again at 5:30 PM", clock(10, 17, 30)), ("try again at 17:30", clock(10, 17, 30)),
                 ("resets Mar 14 at 5pm", clock(14, 17, 0)), ("resets Mar 14, 5pm", clock(14, 17, 0)),
                 ("try again at Mar 14th, 2026 9:00 AM", clock(14, 9, 0)), ("resets on March 12", clock(12, 0, 0)),
                 ("try again in 20ms", now + 60), ("try again in 1 week", now + 7 * 86400),
                 ('"retryDelay": "3600s"', now + 3600),
                 ("resets Mar 9 at 5pm", None), ("try again at Mar 1st, 2026 9:00 AM", None),
                 ("resets 2026-03-09T10:00:00", None), ("reset 1000000000", None),
                 ("resets Feb 30 at 5pm", None), ("try again 5 times", None))
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertEqual(self.adv.parse_reset(text, now), expected)
        new_year = datetime(2026, 12, 30, 12, 0).timestamp()
        self.assertEqual(self.adv.parse_reset("resets Jan 2 at 5pm", new_year),
                         datetime(2027, 1, 2, 17, 0).timestamp())

    def test_echoed_brief_is_not_read_as_a_limit_message(self):
        import time

        brief = "Check the billing retry copy.\nThe banner says usage limit reached, resets in 6 days.\nrate limit"
        calls = []

        def fail(first):
            def consult(provider, model, prompt):
                calls.append(provider)
                echo = "\n".join("> " + line for line in prompt.split("\n"))
                return 1, "", f"{first}\nuser\n{prompt}\n{echo}\nerror: {brief.split(chr(10))[1]}"
            return consult

        for first, marked in (("model is not supported", False), ("429 Too Many Requests", True)):
            with self.subTest(first=first), patch.object(self.adv, "consult", fail(first)), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.exhausted.unlink(missing_ok=True)
                self.adv.route("review", brief, "antigravity", provider="codex")
                state = self.adv.read_exhausted()
                row = json.loads(self.dispatch_log.read_text(encoding="utf-8").splitlines()[-1])
                self.assertEqual(row["outcome"], "quota" if marked else "error")
                self.assertEqual(list(state), ["codex"] if marked else [])
                if marked:
                    self.assertAlmostEqual(self.adv._timestamp(state["codex"]["until"]), time.time() + 5 * 3600,
                                           delta=30)

    def test_only_the_limit_phrase_is_persisted(self):
        self._route(responses={"claude": (1, "", "usage limit reached for key hunter2, try again in 1 hour")})
        self.assertEqual(self.adv.read_exhausted()["claude"]["reason"], "usage limit reached")
        self.assertNotIn("hunter2", self.exhausted.read_text(encoding="utf-8"))

    def test_unusable_until_times_are_dropped(self):
        import time

        for until in ("9999-12-31T23:59:59+00:00", "9999-12-31T23:59:59", "0001-01-01T00:00:00",
                      self.adv._local_iso(time.time() + 8 * 86400), 5, None):
            with self.subTest(until=until):
                self.exhausted.write_text(json.dumps({"providers": {"claude": {"until": until}}}), encoding="utf-8")
                self.assertEqual(self.adv.read_exhausted(), {})
                self.assertEqual(self._cli("review", "--coordinator", "antigravity", "--dry-run")[0], 0)
                self.assertEqual(self._route()[:2], (0, ["claude"]))

    def _route(self, role="review", coordinator="antigravity", responses=None, **kwargs):
        calls, err = [], io.StringIO()
        with patch.object(self.adv, "consult",
                          lambda p, m, pr: calls.append(p) or (responses or {}).get(p, (0, "ok", ""))), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            rc = self.adv.route(role, "brief", coordinator, **kwargs)
        return rc, calls, err.getvalue()

    def _cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = self.adv.main(list(argv))
        return rc, out.getvalue(), err.getvalue()

    def test_quota_hit_is_remembered_across_calls_until_it_expires(self):
        import time

        limit = {"claude": (1, "", "usage limit reached, try again in 2 hours (someone@example.com)")}
        _, calls, _ = self._route(responses=limit)
        self.assertEqual(calls, ["claude", "codex"])
        entry = json.loads(self.exhausted.read_text(encoding="utf-8"))["providers"]["claude"]
        self.assertEqual((entry["source"], entry["role"]), ("advisor", "review"))
        self.assertNotIn("example.com", entry["reason"])
        self.assertAlmostEqual(self.adv._timestamp(entry["until"]), time.time() + 7200, delta=30)

        rc, calls, err = self._route()
        self.assertEqual((rc, calls), (0, ["codex"]))
        self.assertIn("claude: out of usage until", err)
        rows = [json.loads(line) for line in self.dispatch_log.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([(r["provider"], r["outcome"]) for r in rows[-2:]],
                         [("claude", "skipped"), ("codex", "success")])
        self.assertIn("will skip", self._cli("review", "--coordinator", "antigravity", "--dry-run")[1])
        routing = json.loads(self._cli("--routing-json")[1])
        self.assertEqual(list(routing["exhausted"]), ["claude"])

        entry["until"] = "2000-01-01T00:00:00+00:00"
        self.exhausted.write_text(json.dumps({"providers": {"claude": entry}}), encoding="utf-8")
        self.assertEqual(self.adv.read_exhausted(), {})
        self.assertEqual(self._route()[1], ["claude"])

    def test_default_durations_and_opencode_is_remembered(self):
        import time

        self._route("qa", "claude", responses={"opencode": (429, "", "slow down"),
                                               "antigravity": (1, "", "usage limit reached")})
        state = self.adv.read_exhausted()
        # An OpenCode limit pauses only the OpenCode provider that reported it (nvidia by default).
        self.assertNotIn("opencode", state)
        for name, seconds in (("opencode/nvidia", 15 * 60), ("antigravity", 5 * 3600)):
            self.assertAlmostEqual(self.adv._timestamp(state[name]["until"]), time.time() + seconds, delta=30)
        self.assertEqual(self._route("qa", "claude")[1], ["codex"])

    def test_an_opencode_limit_pauses_only_its_opencode_provider(self):
        self.models_file.write_text(json.dumps({"roles": {"qa": [
            {"provider": "opencode", "model": "big-pickle", "opencode_provider": "opencode"},
            {"provider": "opencode", "model": "nvidia/x", "opencode_provider": "nvidia"},
            {"provider": "claude", "model": "sonnet"}]}}), encoding="utf-8")
        self.adv.mark_exhausted("opencode/opencode")
        out = self.adv.read_exhausted()
        planned = self.adv.plan_candidates("qa", "codex")
        self.assertEqual([self.adv.step_exhausted(out, s[0], self.adv.step_via(s)) is not None for s in planned],
                         [True, False, False])
        rc, calls, err = self._cli("--clear-exhausted", "opencode")
        self.assertEqual((rc, json.loads(calls)["exhausted"]), (0, {}))

    def test_explicit_provider_that_is_out_needs_ignore_flag(self):
        self.adv.mark_exhausted("claude", source="manual")
        rc, calls, err = self._route(provider="claude")
        self.assertEqual((rc, calls), (75, []))
        self.assertIn("--ignore-exhausted", err)
        self.assertEqual(self._route(provider="claude", ignore_exhausted=True)[:2], (0, ["claude"]))
        with patch("sys.stdin", io.StringIO("brief")), \
                patch.object(self.adv, "consult", return_value=(0, "ok", "")) as consult:
            rc, _, _ = self._cli("review", "--coordinator", "antigravity", "--provider", "claude",
                                 "--ignore-exhausted")
        self.assertEqual(rc, 0)
        consult.assert_called_once()

    def test_mark_clear_and_status_cli(self):
        import time

        status = lambda: json.loads(self._cli("--status")[1])["exhausted"]
        self.assertEqual(status(), {})
        self.assertEqual(self._cli("--mark-exhausted", "gemini", "--until", "2h30m")[0], 0)
        self.assertEqual(self._cli("--mark-exhausted", "nvidia")[0], 0)
        state = status()
        self.assertEqual((sorted(state), state["antigravity"]["source"]), (["antigravity", "opencode"], "manual"))
        self.assertAlmostEqual(self.adv._timestamp(state["antigravity"]["until"]), time.time() + 9000, delta=30)
        self.assertAlmostEqual(self.adv._timestamp(state["opencode"]["until"]), time.time() + 900, delta=30)
        soon = self.adv._local_iso(time.time() + 3600)
        self._cli("--mark-exhausted", "codex", "--until", soon)
        self.assertEqual(status()["codex"]["until"], soon)
        with self.assertRaises(SystemExit):
            self._cli("--mark-exhausted", "claude", "--until", "yesterday")
        self._cli("--clear-exhausted", "gemini")
        self.assertEqual(sorted(status()), ["codex", "opencode"])
        self._cli("--clear-exhausted", "all")
        self.assertEqual(status(), {})

    def test_skipped_subscriptions_count_toward_paid_fallback(self):
        import sys

        paid = []

        class FakePaid:
            @staticmethod
            def fallback(prompt, ticket):
                paid.append(ticket)
                return 0

        self.adv.mark_exhausted("claude")
        self.adv.mark_exhausted("codex")
        with patch.dict(sys.modules, {"paid": FakePaid}):
            rc, calls, _ = self._route(coordinator_exhausted=True)
        self.assertEqual((rc, calls, paid), (0, [], ["UNTICKETED"]))
        self.assertEqual(self._route()[:2], (75, []))

    def test_damaged_state_file_is_treated_as_empty(self):
        for text in ("{nope", "[]", '{"providers": []}', '{"providers": {"claude": {"until": "soon"}}}'):
            with self.subTest(text=text):
                self.exhausted.write_text(text, encoding="utf-8")
                self.assertEqual(self.adv.read_exhausted(), {})
                self.assertEqual(self._route()[:2], (0, ["claude"]))

    def test_qa_auto_opencode_first_then_failover(self):
        rc, calls, _, _ = self._run_case("qa", "antigravity", responses={"opencode": (429, "", "rate limit")})
        self.assertEqual(rc, 0)
        self.assertEqual(calls, [("opencode", self.adv.NVIDIA_DEFAULT_MODEL), ("claude", "sonnet")])

    def test_small_flag_gates_research_and_implement(self):
        _, c1, _, _ = self._run_case("research", "antigravity", small=False)
        _, c2, _, _ = self._run_case("research", "antigravity", small=True)
        _, c3, _, _ = self._run_case("implement", "antigravity", small=False)
        _, c4, _, _ = self._run_case("implement", "antigravity", small=True)
        self.assertEqual(c1, [("claude", "sonnet")])
        self.assertEqual(c2, [("opencode", self.adv.NVIDIA_DEFAULT_MODEL)])
        self.assertEqual(c3, [("claude", "sonnet")])
        self.assertEqual(c4, [("opencode", self.adv.NVIDIA_DEFAULT_MODEL)])

    def test_cli_writes_one_unicode_reply_to_legacy_windows_pipe(self):
        from unittest.mock import patch

        reply = "Bid \u2192 \u0639\u0631\u0628\u064a \U0001f600"
        for role, provider in (("implement", "antigravity"), ("qa", "opencode")):
            with self.subTest(role=role), io.TextIOWrapper(io.BytesIO(), encoding="cp1252") as out:
                with patch("sys.stdin", io.StringIO("brief")), contextlib.redirect_stdout(out), \
                        contextlib.redirect_stderr(io.StringIO()), \
                        patch.object(self.adv, "consult", return_value=(0, reply, "")) as consult:
                    rc = self.adv.main([role, "--coordinator", "claude", "--provider", provider])
                self.assertEqual(rc, 0)
                consult.assert_called_once()
                out.flush()
                self.assertEqual(out.buffer.getvalue().decode("utf-8").splitlines(), [reply])

    def test_database_advisor_is_draft_only_and_uses_standard_routing(self):
        rc, calls, prompts, _ = self._run_case("db-administrator", "codex", small=True)
        self.assertEqual(rc, 0)
        self.assertEqual(calls, [("antigravity", "gemini-4-neon-medium")])
        self.assertIn("# Team DB Administrator", prompts[0])
        self.assertIn("No tools, files or actions", prompts[0])

    def test_backend_and_frontend_roles_routing_and_prompts(self):
        _, c_be_ag, p_be_ag, _ = self._run_case("backend", "antigravity", small=False)
        _, c_be_cl, _, _ = self._run_case("backend", "claude", small=False)
        _, c_be_fail, _, _ = self._run_case(
            "backend", "codex", small=False, responses={"antigravity": (1, "", "usage limit reached")}
        )
        _, c_be_small, _, _ = self._run_case("backend", "antigravity", small=True)
        self.assertEqual(c_be_ag, [("claude", "sonnet")])
        self.assertIn("# Team Backend Developer", p_be_ag[0])
        self.assertEqual(c_be_cl, [("antigravity", "gemini-4-neon-medium")])
        self.assertEqual(c_be_fail, [("antigravity", "gemini-4-neon-medium"), ("claude", "sonnet")])
        self.assertEqual(c_be_small, [("opencode", self.adv.NVIDIA_DEFAULT_MODEL)])

        _, c_fe_ag, p_fe_ag, _ = self._run_case("frontend", "antigravity", small=False)
        _, c_fe_cl, _, _ = self._run_case("frontend", "claude", small=False)
        _, c_fe_fail, _, _ = self._run_case(
            "frontend", "codex", small=False, responses={"claude": (1, "", "usage limit reached")}
        )
        _, c_fe_small, _, _ = self._run_case("frontend", "antigravity", small=True)
        self.assertEqual(c_fe_ag, [("claude", "sonnet")])
        self.assertIn("# Team Frontend Developer", p_fe_ag[0])
        self.assertEqual(c_fe_cl, [("antigravity", "gemini-4-neon-medium")])
        self.assertEqual(c_fe_fail, [("claude", "sonnet"), ("antigravity", "gemini-4-neon-medium")])
        self.assertEqual(c_fe_small, [("opencode", self.adv.NVIDIA_DEFAULT_MODEL)])

    def test_heavy_roles_never_route_to_opencode_in_auto(self):
        _, c_design, p_design, _ = self._run_case("design", "antigravity", small=True)
        _, c_design_cl, _, _ = self._run_case("design", "claude", small=True)
        _, c_review, _, _ = self._run_case("review", "antigravity", small=True)
        _, c_arch, _, _ = self._run_case("architecture", "antigravity", small=True)
        self.assertEqual(c_design, [("claude", "sonnet")])
        self.assertIn("# Team Designer", p_design[0])
        self.assertEqual(c_design_cl, [("antigravity", "gemini-4-neon-medium")])
        self.assertEqual(c_review, [("claude", "sonnet")])
        self.assertEqual(c_arch, [("claude", "opus")])

    def test_opencode_step_in_a_normal_role_chain(self):
        def write(chain):
            self.models_file.write_text(json.dumps({"opencode_model": "my/default", "roles": {"review": chain}}),
                                        encoding="utf-8")

        write([{"provider": "nvidia", "model": "my/review-model"}, {"provider": "claude", "model": "opus"}])
        self.assertEqual(self.adv.role_candidates("review"), [("opencode", "my/review-model"), ("claude", "opus")])
        _, calls, _, _ = self._run_case("review", "antigravity")
        self.assertEqual(calls, [("opencode", "my/review-model")])
        self.assertEqual(self.adv.plan_candidates("review", "codex", "opencode"), [("opencode", "my/review-model")])
        # An OpenCode coordinator skips its own provider.
        self.assertEqual(self.adv.plan_candidates("review", "opencode"), [("claude", "opus")])
        matrix = self.adv.routing_matrix()["roles"]["review"]
        self.assertEqual(matrix["chain"], [["opencode", "my/review-model"], ["claude", "opus"]])
        self.assertEqual(matrix["plans"]["claude"]["normal"], [["opencode", "my/review-model"]])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.adv.main(["review", "--coordinator", "antigravity", "--dry-run"])
        self.assertIn("1. opencode nvidia/my/review-model", out.getvalue())

        write([{"provider": "opencode", "model": None}, {"provider": "claude", "model": "opus"}])
        _, calls, _, _ = self._run_case("review", "antigravity")
        self.assertEqual(calls, [("opencode", "my/default")])
        # A small-task role whose chain starts with OpenCode tries the model chosen there first, once.
        self.models_file.write_text(json.dumps({"opencode_model": "my/default", "roles": {
            "qa": [{"provider": "opencode", "model": "my/qa-model"}, {"provider": "codex"}]}}), encoding="utf-8")
        self.assertEqual([p for p in self.adv.plan_candidates("qa", "claude") if p[0] == "opencode"],
                         [("opencode", "my/qa-model")])
        # Later in the chain, OpenCode still goes first for small tasks, without trying one model twice.
        self.models_file.write_text(json.dumps({"opencode_model": "my/default", "roles": {
            "qa": [{"provider": "codex"}, {"provider": "opencode"}]}}), encoding="utf-8")
        self.assertEqual([p for p, _ in self.adv.plan_candidates("qa", "claude")], ["opencode", "codex"])

        write([{"provider": "nope", "model": "x"}])
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(self.adv.role_candidates("review"), list(self.adv.roles["review"][0]))
        self.assertIn("invalid entry", err.getvalue())

    def test_opencode_step_with_its_own_provider(self):
        from unittest.mock import patch

        self.models_file.write_text(json.dumps({"opencode_model": "nvidia/default", "roles": {"review": [
            {"provider": "opencode", "model": "big-pickle", "opencode_provider": "opencode"},
            {"provider": "opencode", "model": "nvidia/x", "opencode_provider": "nvidia"},
            {"provider": "claude", "model": "opus"}]}}), encoding="utf-8")
        self.assertEqual(self.adv.role_candidates("review"),
                         [("opencode", "big-pickle", "opencode"), ("opencode", "nvidia/x", "nvidia"), ("claude", "opus")])
        # The global provider needs no per-step copy, so plans name only providers that differ.
        self.assertEqual(self.adv.plan_candidates("review", "codex"),
                         [("opencode", "big-pickle", "opencode"), ("opencode", "nvidia/x"), ("claude", "opus")])
        matrix = self.adv.routing_matrix()["roles"]["review"]
        self.assertEqual(matrix["chain"][0], ["opencode", "big-pickle", "opencode"])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.adv.main(["review", "--coordinator", "codex", "--dry-run"])
        self.assertIn("1. opencode opencode/big-pickle", out.getvalue())
        self.assertIn("2. opencode nvidia/nvidia/x", out.getvalue())
        sent = []
        fake = lambda req, timeout: (sent.append(json.loads(req.data)) or io.BytesIO(b'{"data": {"text": "ok"}}'))
        with patch.object(self.adv, "_read_opencode_service", return_value=("http://127.0.0.1:1", "x")), \
                patch.object(self.adv.urllib.request, "urlopen", side_effect=fake):
            self.assertEqual(self.adv.consult("opencode", "big-pickle", "p", via="opencode")[:2], (0, "ok"))
            self.adv.consult("opencode", "nvidia/x", "p")
        self.assertEqual([s["model"] for s in sent],
                         [{"providerID": "opencode", "id": "big-pickle"}, {"providerID": "nvidia", "id": "nvidia/x"}])
        for bad in ("a/b", "", 3):
            self.models_file.write_text(json.dumps({"roles": {"review": [
                {"provider": "opencode", "model": "m", "opencode_provider": bad}]}}), encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertEqual(self.adv.role_candidates("review"), list(self.adv.roles["review"][0]))
            self.assertIn("invalid entry", err.getvalue())

    def test_opencode_failures_in_a_normal_chain_fall_through_without_counting_for_paid_fallback(self):
        self.models_file.write_text(json.dumps({"roles": {"review": [
            {"provider": "opencode"}, {"provider": "claude", "model": "opus"}, {"provider": "codex"}]}}),
            encoding="utf-8")
        for failure in ((429, "", "rate limit"), (401, "", "no key"), (502, "", "bad gateway"), (0, "", "")):
            _, calls, _, paid = self._run_case("review", "antigravity", coordinator_exhausted=True,
                                               responses={"opencode": failure})
            self.assertEqual([x[0] for x in calls], ["opencode", "claude"])
            self.assertEqual(paid, [])
        rc, _, _, paid = self._run_case("review", "antigravity", coordinator_exhausted=True, responses={
            "opencode": (429, "", "rate limit"), "claude": (1, "", "usage limit reached")})
        self.assertEqual((rc, paid), (0, []))  # codex answered
        rc, calls, _, paid = self._run_case("review", "antigravity", coordinator_exhausted=True, responses={
            "opencode": (429, "", "rate limit"), "claude": (1, "", "usage limit reached"),
            "codex": (1, "", "usage limit reached")})
        self.assertEqual(paid, ["PROJ-42"])  # both other subscriptions are out

    def test_unreadable_opencode_response_is_a_failure_not_a_crash(self):
        from unittest.mock import patch

        with patch.object(self.adv, "_read_opencode_service", return_value=("http://127.0.0.1:1", "x")), \
                patch.object(self.adv.urllib.request, "urlopen", return_value=io.BytesIO(b"<html>")):
            code, reply, err = self.adv.consult_opencode("m", "p")
        self.assertEqual((code, reply), (1, ""))
        self.assertIn("unreadable", err)

    def test_opencode_coordinator_uses_all_three_subscriptions(self):
        rc, calls, _, paid_calls = self._run_case(
            "qa", "opencode", small=True, coordinator_exhausted=True, ticket="GH-99",
            responses={
                "antigravity": (1, "", "usage limit reached"),
                "claude": (1, "", "usage limit reached"),
                "codex": (1, "", "usage limit reached"),
            },
        )
        self.assertEqual(rc, 0)
        self.assertEqual([x[0] for x in calls], ["antigravity", "claude", "codex"])
        self.assertEqual(paid_calls, ["GH-99"])

    def test_paid_fallback_does_not_fire_on_opencode_plus_one_sub(self):
        rc, calls, _, paid_calls = self._run_case(
            "qa", "antigravity", coordinator_exhausted=True,
            responses={
                "opencode": (429, "", "rate limit"),
                "claude": (1, "", "usage limit reached"),
                "codex": (1, "", "ordinary failure"),
            },
        )
        self.assertEqual(rc, 1)
        self.assertEqual(paid_calls, [])
        self.assertEqual([x[0] for x in calls], ["opencode", "claude", "codex"])

    def test_allowed_roles_and_skill_map_overrides(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx:
                self.adv.main(["frontend", "--coordinator", "codex"], allowed_roles=("qa", "backend"))
        self.assertEqual(ctx.exception.code, 2)

        orig_consult = self.adv.consult
        prompts = []
        self.adv.consult = lambda p, m, pr: (prompts.append(pr) or (0, "ok", ""))
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                rc = self.adv.route("backend", "brief", "antigravity", skill_map={"backend": "developer"})
        finally:
            self.adv.consult = orig_consult
        self.assertEqual(rc, 0)
        self.assertIn("# Team Developer", prompts[0])

    def test_main_ticket_validation_rejects_bad_key(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx:
                self.adv.main(["qa", "--coordinator", "codex", "--ticket", "BAD KEY!"])
        self.assertEqual(ctx.exception.code, 2)


class OpencodeCliLookupTests(unittest.TestCase):
    """Desktop CLI first, then PATH. Temp folders only; no real CLI is found or run."""

    def setUp(self):
        self.adv = load_module("tmpl_advisor_cli", REPO_ROOT / "skills/team/scripts/advisor.py")
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.local = self.root / "local"
        self.home = self.root / "home"
        self.on_path = {}

    def tearDown(self):
        self._tmp.cleanup()

    def touch(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("", encoding="utf-8")
        return str(path)

    def find(self, *, win=True, mac=False, **env):
        with patch.object(self.adv, "IS_WIN", win), patch.object(self.adv, "IS_MAC", mac), \
                patch.object(self.adv.Path, "home", return_value=self.home), \
                patch.object(self.adv.shutil, "which", side_effect=self.on_path.get), \
                patch.dict("os.environ", {"LOCALAPPDATA": str(self.local), "TEAM_OPENCODE_BIN": "", **env}):
            return self.adv.opencode_cli()

    def test_windows_desktop_cli_wins_over_path(self):
        self.on_path = {"opencode": "npm-opencode", "opencode-cli": "path-opencode-cli"}
        desktop = self.local / "Programs/ai.opencode.desktop"
        self.assertEqual(self.find(), "path-opencode-cli")
        older = self.touch(desktop / "resources/opencode-cli.exe")
        self.assertEqual(self.find(), older)
        current = self.touch(desktop / "opencode-cli.exe")
        self.assertEqual(self.find(), current)
        self.assertEqual(self.find(TEAM_OPENCODE_BIN="mine"), "mine")

    def test_windows_without_localappdata_uses_the_home_folder(self):
        exe = self.touch(self.home / "AppData/Local/Programs/ai.opencode.desktop/opencode-cli.exe")
        self.assertEqual(self.find(LOCALAPPDATA=""), exe)

    def test_path_opencode_is_the_last_choice(self):
        self.assertEqual(self.find(), "opencode-cli")
        self.on_path = {"opencode": "npm-opencode"}
        self.assertEqual(self.find(), "npm-opencode")

    def test_linux_uses_path_then_local_bin(self):
        local = self.touch(self.home / ".local/bin/opencode")
        self.assertEqual(self.find(win=False), local)
        self.on_path = {"opencode": "path-opencode"}
        self.assertEqual(self.find(win=False), "path-opencode")


class PaidLedgerTests(unittest.TestCase):
    def setUp(self):
        self.paid = load_module("tmpl_paid", REPO_ROOT / "skills/team/scripts/paid.py")

    def test_reserve_enforces_ticket_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "budget.sqlite3"
            db = sqlite3.connect(db_path)
            for _ in range(5):
                self.paid.reserve(db, "PROJ-1", "2026-12-20")
            with self.assertRaises(ValueError):
                self.paid.reserve(db, "PROJ-1", "2026-12-20")
            # Different ticket still allowed under daily cap
            self.paid.reserve(db, "PROJ-2", "2026-12-20")
            db.close()

    def test_fallback_prints_dollars_not_micro_usd(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.paid.DB = Path(tmp) / "sub" / "budget.sqlite3"
            orig_key, orig_send = self.paid.key, self.paid.send
            self.paid.key = lambda: "sk-" + "ant-test-placeholder"
            self.paid.send = lambda secret, prompt: {
                "model": self.paid.MODEL,
                "usage": {"input_tokens": 1000, "output_tokens": 200},
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": "hello"}],
            }
            err_buf, out_buf = io.StringIO(), io.StringIO()
            try:
                with contextlib.redirect_stderr(err_buf), contextlib.redirect_stdout(out_buf):
                    rc = self.paid.fallback("test prompt", "PROJ-9")
            finally:
                self.paid.key, self.paid.send = orig_key, orig_send
            self.assertEqual(rc, 0)
            self.assertEqual(out_buf.getvalue().strip(), "hello")
            # 3*1000 + 15*200 = 6000 micro-USD = $0.006000
            self.assertIn("USD 0.006000", err_buf.getvalue())


class PlannerTests(unittest.TestCase):
    def setUp(self):
        self.plan = load_module("tmpl_plan", REPO_ROOT / "skills/team-planner/scripts/plan.py")

    def test_prepare_generic_keys_and_reject_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            for key, expected in [("proj-42", "PROJ-42"), ("gh-99", "GH-99"), ("local-auth-fix", "local-auth-fix")]:
                folder = self.plan.prepare(key, root=tmp)
                self.assertEqual(folder.name, expected)
                self.assertEqual(sorted(p.name for p in folder.iterdir()), ["decisions.md", "plan.md", "progress.md"])
            with self.assertRaises(ValueError):
                self.plan.prepare("../escape", root=tmp)


class InstallAndInitTests(unittest.TestCase):
    def setUp(self):
        self.install = load_module("tmpl_install", REPO_ROOT / "install.py")
        self.init_proj = load_module("tmpl_init", REPO_ROOT / "init_project.py")

    def test_install_doctor_and_uninstall_preserve_user_rules(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            claude_md = home / ".claude" / "CLAUDE.md"
            claude_md.parent.mkdir(parents=True, exist_ok=True)
            claude_md.write_text("# Personal\n- Keep my grill-me rule.\n", encoding="utf-8")

            gemini_cfg = home / ".gemini" / "config" / "skills.json"
            gemini_cfg.parent.mkdir(parents=True, exist_ok=True)
            gemini_cfg.write_text(json.dumps({"entries": [{"path": "~/other-skills"}]}), encoding="utf-8")

            # Install twice (idempotency check)
            self.assertEqual(self.install.main(["--home", str(home)]), 0)
            self.assertEqual(self.install.main(["--home", str(home)]), 0)
            self.assertEqual(self.install.main(["--home", str(home), "--doctor"]), 0)

            claude_text = claude_md.read_text(encoding="utf-8")
            self.assertIn("grill-me", claude_text)
            self.assertEqual(claude_text.count("<!-- agent-team:start -->"), 1)

            cfg_data = json.loads(gemini_cfg.read_text(encoding="utf-8"))
            self.assertEqual(
                [e["path"] for e in cfg_data["entries"]],
                ["~/other-skills", "~/.agents/skills"],
            )

            # Uninstall cleanly removes only managed items
            self.assertEqual(self.install.main(["--home", str(home), "--uninstall"]), 0)
            claude_after = claude_md.read_text(encoding="utf-8")
            self.assertIn("grill-me", claude_after)
            self.assertNotIn("agent-team:start", claude_after)
            cfg_after = json.loads(gemini_cfg.read_text(encoding="utf-8"))
            self.assertEqual([e["path"] for e in cfg_after["entries"]], ["~/other-skills"])

    def test_install_hosts_filter_touches_only_selected_hosts(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self.assertEqual(self.install.main(["--home", str(home), "--hosts", "codex"]), 0)
            self.assertTrue((home / ".agents" / "skills" / "team" / "SKILL.md").is_file())
            self.assertTrue((home / ".codex" / "skills" / "team" / "SKILL.md").is_file())
            self.assertIn("agent-team:start", (home / ".codex" / "AGENTS.md").read_text(encoding="utf-8"))
            self.assertFalse((home / ".claude").exists())
            self.assertFalse((home / ".gemini").exists())
            self.assertFalse((home / ".config" / "opencode").exists())
            self.assertEqual(self.install.main(["--home", str(home), "--hosts", "codex", "--doctor"]), 0)
            # OpenCode reads Claude's skills folder, so it gets that root but only its own rules file.
            self.assertEqual(self.install.main(["--home", str(home), "--hosts", "opencode"]), 0)
            self.assertTrue((home / ".claude" / "skills" / "team" / "SKILL.md").is_file())
            self.assertFalse((home / ".claude" / "CLAUDE.md").exists())
            self.assertTrue((home / ".config" / "opencode" / "AGENTS.md").is_file())
            with self.assertRaises(SystemExit):
                self.install.main(["--home", str(home), "--hosts", "bogus"])
            self.assertEqual(self.install.main(["--home", str(home), "--uninstall"]), 0)

    def test_init_project_detects_stacks_and_respects_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            node_repo = Path(tmp) / "web-app"
            node_repo.mkdir()
            (node_repo / "package.json").write_text(
                json.dumps({"scripts": {"build": "tsc", "test": "vitest"}}), encoding="utf-8"
            )
            (node_repo / "pnpm-lock.yaml").write_text("", encoding="utf-8")
            self.assertEqual(self.init_proj.main([str(node_repo)]), 0)
            agents_text = (node_repo / "AGENTS.md").read_text(encoding="utf-8")
            self.assertIn("pnpm build", agents_text)
            self.assertIn("pnpm test", agents_text)
            self.assertIn(".agents/plans/", (node_repo / ".gitignore").read_text(encoding="utf-8"))

            # No overwrite by default
            (node_repo / "AGENTS.md").write_text("# Custom\n", encoding="utf-8")
            self.assertEqual(self.init_proj.main([str(node_repo)]), 0)
            self.assertEqual((node_repo / "AGENTS.md").read_text(encoding="utf-8"), "# Custom\n")
            self.assertEqual((node_repo / ".gitignore").read_text(encoding="utf-8").count(".agents/plans/"), 1)

            # --force overwrites
            self.assertEqual(self.init_proj.main([str(node_repo), "--force"]), 0)
            self.assertIn("pnpm build", (node_repo / "AGENTS.md").read_text(encoding="utf-8"))

            # .NET detection
            dotnet_repo = Path(tmp) / "svc"
            dotnet_repo.mkdir()
            (dotnet_repo / "App.csproj").write_text("<Project />", encoding="utf-8")
            self.assertEqual(self.init_proj.main([str(dotnet_repo)]), 0)
            self.assertIn("dotnet build", (dotnet_repo / "AGENTS.md").read_text(encoding="utf-8"))

            # Python detection
            py_repo = Path(tmp) / "py-tool"
            py_repo.mkdir()
            (py_repo / "pyproject.toml").write_text("[project]\nname='x'\n", encoding="utf-8")
            self.assertEqual(self.init_proj.main([str(py_repo)]), 0)
            self.assertIn("pytest -q", (py_repo / "AGENTS.md").read_text(encoding="utf-8"))

            # Empty repo
            empty_repo = Path(tmp) / "empty"
            empty_repo.mkdir()
            self.assertEqual(self.init_proj.main([str(empty_repo)]), 0)
            self.assertTrue((empty_repo / "CLAUDE.md").is_file())
            self.assertTrue((empty_repo / ".agents" / "skills.json").is_file())


if __name__ == "__main__":
    unittest.main()
