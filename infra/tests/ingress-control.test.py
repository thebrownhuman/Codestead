#!/usr/bin/env python3
"""Adversarial tests for persistent ingress quarantine and recovery state."""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "infra" / "ops" / "ingress-control.py"


def load_helper():
    specification = importlib.util.spec_from_file_location("ingress_control", HELPER)
    if specification is None or specification.loader is None:
        raise AssertionError("ingress-control helper is not importable")
    module = importlib.util.module_from_spec(specification)
    sys.modules[specification.name] = module
    specification.loader.exec_module(module)
    return module


@unittest.skipUnless(sys.platform.startswith("linux") and os.geteuid() == 0, "requires Linux root")
class IngressControlTests(unittest.TestCase):
    def setUp(self) -> None:
        self.helper = load_helper()
        self.temporary = tempfile.TemporaryDirectory(prefix="codestead-ingress-control-", dir="/tmp")
        self.root = Path(self.temporary.name)
        os.chown(self.root, 0, 0)
        os.chmod(self.root, 0o700)
        self.control = self.root / "control"
        self.helper.ensure_control_directory(self.control)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_quarantine_is_exact_root_only_and_idempotent(self) -> None:
        self.helper.create_release_quarantine(self.control)
        self.helper.create_release_quarantine(self.control)
        marker = self.control / "release-quarantine"
        metadata = os.lstat(marker)
        self.assertEqual(marker.read_bytes(), b"codestead-release-quarantine-v1\n")
        self.assertTrue(stat.S_ISREG(metadata.st_mode))
        self.assertEqual((metadata.st_uid, metadata.st_gid), (0, 0))
        self.assertEqual(stat.S_IMODE(metadata.st_mode), 0o600)
        self.assertEqual(metadata.st_nlink, 1)
        self.assertEqual(self.helper.status(self.control, 100), "release-quarantined")

    def test_clear_quarantine_rejects_forged_marker(self) -> None:
        marker = self.control / "release-quarantine"
        marker.write_bytes(b"forged\n")
        os.chown(marker, 0, 0)
        os.chmod(marker, 0o600)
        with self.assertRaises(self.helper.ControlError):
            self.helper.clear_release_quarantine(self.control)
        self.assertTrue(marker.exists())

    def test_reset_recovery_never_clears_release_quarantine(self) -> None:
        self.helper.record_failure(self.control, 100)
        self.helper.create_release_quarantine(self.control)
        self.helper.reset_recovery(self.control)
        self.assertTrue((self.control / "release-quarantine").exists())
        self.assertFalse((self.control / "recovery-state.env").exists())

    def test_recovery_backoff_and_fifth_failure_exhaustion(self) -> None:
        expected = ((100, 1, 130), (130, 2, 190), (190, 3, 310), (310, 4, 550))
        for now, count, next_epoch in expected:
            result = self.helper.record_failure(self.control, now)
            self.assertEqual(result, f"recovery-wait:{self.helper.BACKOFF_SECONDS[count - 1]}")
            state = self.helper.read_recovery_state(self.control)
            self.assertEqual((state.failure_count, state.incident_started_epoch, state.next_attempt_epoch), (count, 100, next_epoch))

        self.assertEqual(self.helper.record_failure(self.control, 550), "recovery-exhausted")
        self.assertEqual(self.helper.status(self.control, 1000), "recovery-exhausted")
        self.helper.reset_recovery(self.control)
        self.assertEqual(self.helper.status(self.control, 1000), "clear")

    def exhaust(self) -> None:
        for now in (100, 130, 190, 310):
            self.helper.record_failure(self.control, now)
        self.assertEqual(self.helper.record_failure(self.control, 550), "recovery-exhausted")

    def write_state(self, name: str, payload: bytes) -> Path:
        path = self.control / name
        path.write_bytes(payload)
        os.chown(path, 0, 0)
        os.chmod(path, 0o600)
        return path

    def test_exhaustion_alerts_once_then_retries_slowly_until_success(self) -> None:
        self.exhaust()
        marker = self.control / "recovery-exhausted"
        self.assertEqual(
            marker.read_bytes(),
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=550\nnext_attempt_epoch=4150\n",
        )
        self.assertEqual(self.helper.status(self.control, 4149), "recovery-exhausted")
        self.assertEqual(self.helper.status(self.control, 4150), "recovery-exhausted-ready")
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_failure(self.control, 4149)
        # A failed slow retry is quiet (no second "recovery-exhausted") and waits another hour.
        self.assertEqual(self.helper.record_failure(self.control, 4200), "recovery-exhausted-wait:3600")
        self.assertEqual(
            marker.read_bytes(),
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=550\nnext_attempt_epoch=7800\n",
        )
        self.assertEqual(self.helper.status(self.control, 7799), "recovery-exhausted")
        self.assertEqual(self.helper.status(self.control, 7800), "recovery-exhausted-ready")
        self.helper.record_success(self.control)
        self.assertFalse(marker.exists())
        self.assertFalse((self.control / "recovery-state.env").exists())
        self.assertEqual(self.helper.status(self.control, 7800), "clear")

    def test_success_never_clears_release_quarantine_during_exhaustion(self) -> None:
        self.exhaust()
        self.helper.create_release_quarantine(self.control)
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_success(self.control)
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_failure(self.control, 9000)
        self.assertEqual(self.helper.status(self.control, 9000), "release-quarantined")
        self.assertTrue((self.control / "recovery-exhausted").exists())

    def test_legacy_exhausted_marker_is_retried_after_upgrade(self) -> None:
        legacy = b"codestead-ingress-recovery-exhausted-v1\n"
        self.write_state("recovery-exhausted", legacy)
        self.assertEqual(self.helper.status(self.control, 100), "recovery-exhausted-ready")
        self.assertEqual(self.helper.record_failure(self.control, 100), "recovery-exhausted-wait:3600")
        self.assertEqual(
            (self.control / "recovery-exhausted").read_bytes(),
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=100\nnext_attempt_epoch=3700\n",
        )
        self.write_state("recovery-exhausted", legacy)
        self.helper.record_success(self.control)
        self.assertEqual(self.helper.status(self.control, 100), "clear")
        self.write_state("recovery-exhausted", legacy)
        self.helper.reset_recovery(self.control)
        self.assertEqual(self.helper.status(self.control, 100), "clear")

    def test_malformed_exhausted_marker_fails_closed(self) -> None:
        bad_payloads = (
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=550\nnext_attempt_epoch=551\n",
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=550\n",
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=0550\nnext_attempt_epoch=4150\n",
            b"codestead-ingress-recovery-exhausted-v2\nexhausted_epoch=550\nnext_attempt_epoch=4150\nextra=1\n",
            b"codestead-ingress-recovery-exhausted-v3\nexhausted_epoch=550\nnext_attempt_epoch=4150\n",
            b"codestead-ingress-recovery-exhausted-v1",
        )
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                self.write_state("recovery-exhausted", payload)
                for operation in (
                    lambda: self.helper.status(self.control, 9000),
                    lambda: self.helper.record_failure(self.control, 9000),
                    lambda: self.helper.record_success(self.control),
                    lambda: self.helper.reset_recovery(self.control),
                ):
                    with self.assertRaises(self.helper.ControlError):
                        operation()

    def test_probe_failure_streak_counts_consecutive_failures_only(self) -> None:
        self.assertEqual(self.helper.record_probe_failure(self.control, 100), "probe-failure:1")
        self.assertEqual(self.helper.record_probe_failure(self.control, 160), "probe-failure:2")
        self.assertEqual(self.helper.status(self.control, 160), "clear")
        self.assertEqual(self.helper.record_probe_failure(self.control, 220), "probe-failure:3")
        self.assertEqual(self.helper.record_probe_failure(self.control, 280), "probe-failure:3")
        self.assertEqual(
            (self.control / "probe-failures.env").read_bytes(),
            b"schema=1\nconsecutive_failures=3\nlast_failure_epoch=280\n",
        )
        self.helper.reset_probe_failures(self.control)
        self.assertFalse((self.control / "probe-failures.env").exists())
        self.helper.reset_probe_failures(self.control)
        self.assertEqual(self.helper.record_probe_failure(self.control, 300), "probe-failure:1")
        # A failure long after the previous one starts a new streak, and so does a clock step back.
        stale = 300 + self.helper.PROBE_STREAK_WINDOW_SECONDS + 1
        self.assertEqual(self.helper.record_probe_failure(self.control, stale), "probe-failure:1")
        self.assertEqual(self.helper.record_probe_failure(self.control, stale - 10), "probe-failure:1")

    def test_probe_failure_streak_only_counts_while_recovery_is_clear(self) -> None:
        self.helper.create_release_quarantine(self.control)
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_probe_failure(self.control, 100)
        self.helper.clear_release_quarantine(self.control)
        self.helper.record_failure(self.control, 100)
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_probe_failure(self.control, 200)
        self.helper.reset_recovery(self.control)
        self.exhaust()
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_probe_failure(self.control, 9000)
        self.assertFalse((self.control / "probe-failures.env").exists())

    def test_recovery_outcomes_and_reset_clear_the_probe_streak(self) -> None:
        streak = self.control / "probe-failures.env"
        for clear in (
            lambda: self.helper.record_failure(self.control, 1000),
            lambda: self.helper.record_success(self.control),
            lambda: self.helper.reset_recovery(self.control),
        ):
            with self.subTest(clear=clear):
                self.helper.reset_recovery(self.control)
                self.helper.record_probe_failure(self.control, 900)
                self.assertTrue(streak.exists())
                clear()
                self.assertFalse(streak.exists())

    def test_malformed_probe_streak_fails_closed(self) -> None:
        bad_payloads = (
            b"schema=1\nconsecutive_failures=0\nlast_failure_epoch=100\n",
            b"schema=1\nconsecutive_failures=4\nlast_failure_epoch=100\n",
            b"schema=1\nconsecutive_failures=1\nlast_failure_epoch=-1\n",
            b"schema=2\nconsecutive_failures=1\nlast_failure_epoch=100\n",
            b"schema=1\nconsecutive_failures=1\nlast_failure_epoch=100\nextra=1\n",
        )
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                self.write_state("probe-failures.env", payload)
                with self.assertRaises(self.helper.ControlError):
                    self.helper.status(self.control, 200)
                with self.assertRaises(self.helper.ControlError):
                    self.helper.record_probe_failure(self.control, 200)
                with self.assertRaises(self.helper.ControlError):
                    self.helper.reset_probe_failures(self.control)

    def test_docker_outage_is_new_once_until_docker_answers_again(self) -> None:
        marker = self.control / "docker-outage"
        self.assertEqual(self.helper.record_docker_outage(self.control), "docker-outage:new")
        self.assertEqual(self.helper.record_docker_outage(self.control), "docker-outage:known")
        self.assertEqual(marker.read_bytes(), b"codestead-ingress-docker-outage-v1\n")
        self.assertEqual(stat.S_IMODE(marker.stat().st_mode), 0o600)
        # An outage never changes what recovery may do next.
        self.assertEqual(self.helper.status(self.control, 100), "clear")
        for clear in (
            lambda: self.helper.clear_docker_outage(self.control),
            lambda: self.helper.reset_probe_failures(self.control),
            lambda: self.helper.record_failure(self.control, 1000),
            lambda: self.helper.record_success(self.control),
            lambda: self.helper.reset_recovery(self.control),
        ):
            with self.subTest(clear=clear):
                self.helper.record_docker_outage(self.control)
                self.assertTrue(marker.exists())
                clear()
                self.assertFalse(marker.exists())
                self.assertEqual(self.helper.record_docker_outage(self.control), "docker-outage:new")
        self.helper.clear_docker_outage(self.control)
        self.helper.clear_docker_outage(self.control)

    def test_failed_probe_keeps_the_docker_outage_record(self) -> None:
        self.helper.record_docker_outage(self.control)
        self.helper.record_probe_failure(self.control, 100)
        self.assertEqual(self.helper.record_docker_outage(self.control), "docker-outage:known")

    def test_docker_outage_is_blocked_by_quarantine_and_malformed_markers(self) -> None:
        self.helper.create_release_quarantine(self.control)
        with self.assertRaises(self.helper.ControlError):
            self.helper.record_docker_outage(self.control)
        self.assertFalse((self.control / "docker-outage").exists())
        self.helper.clear_release_quarantine(self.control)
        self.write_state("docker-outage", b"codestead-ingress-docker-outage-v2\n")
        for operation in (
            lambda: self.helper.status(self.control, 100),
            lambda: self.helper.record_docker_outage(self.control),
            lambda: self.helper.clear_docker_outage(self.control),
            lambda: self.helper.record_failure(self.control, 100),
            lambda: self.helper.record_success(self.control),
            lambda: self.helper.reset_probe_failures(self.control),
            lambda: self.helper.reset_recovery(self.control),
        ):
            with self.subTest(operation=operation), self.assertRaises(self.helper.ControlError):
                operation()
        self.assertFalse((self.control / "recovery-state.env").exists())

    def test_status_reports_wait_and_ready(self) -> None:
        self.helper.record_failure(self.control, 100)
        self.assertEqual(self.helper.status(self.control, 101), "recovery-wait:29")
        self.assertEqual(self.helper.status(self.control, 130), "recovery-ready:1")

    def test_success_clears_non_exhausted_state_durably(self) -> None:
        self.helper.record_failure(self.control, 100)
        self.helper.record_success(self.control)
        self.assertFalse((self.control / "recovery-state.env").exists())
        self.assertEqual(self.helper.status(self.control, 200), "clear")

    def test_malformed_and_stale_state_fail_closed(self) -> None:
        state = self.control / "recovery-state.env"
        bad_payloads = (
            b"schema=2\nfailure_count=1\nincident_started_epoch=100\nnext_attempt_epoch=130\n",
            b"schema=1\nfailure_count=-1\nincident_started_epoch=100\nnext_attempt_epoch=130\n",
            b"schema=1\nfailure_count=1\nincident_started_epoch=100\nnext_attempt_epoch=130\nextra=1\n",
            b"schema=1\r\nfailure_count=1\r\nincident_started_epoch=100\r\nnext_attempt_epoch=130\r\n",
        )
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                state.write_bytes(payload)
                os.chown(state, 0, 0)
                os.chmod(state, 0o600)
                with self.assertRaises(self.helper.ControlError):
                    self.helper.status(self.control, 200)

    def test_symlink_hardlink_and_wrong_mode_fail_closed(self) -> None:
        state = self.control / "recovery-state.env"
        sentinel = self.root / "sentinel"
        sentinel.write_bytes(b"unchanged")
        state.symlink_to(sentinel)
        with self.assertRaises(self.helper.ControlError):
            self.helper.status(self.control, 200)
        state.unlink()

        self.helper.record_failure(self.control, 100)
        hardlink = self.root / "hardlink"
        os.link(state, hardlink)
        with self.assertRaises(self.helper.ControlError):
            self.helper.status(self.control, 200)
        hardlink.unlink()
        os.chmod(state, 0o640)
        with self.assertRaises(self.helper.ControlError):
            self.helper.status(self.control, 200)

    def test_wrong_owner_and_writable_ancestor_fail_closed(self) -> None:
        self.helper.record_failure(self.control, 100)
        state = self.control / "recovery-state.env"
        os.chown(state, 1, 1)
        with self.assertRaises(self.helper.ControlError):
            self.helper.status(self.control, 200)
        os.chown(state, 0, 0)
        os.chmod(self.root, 0o770)
        with self.assertRaises(self.helper.ControlError):
            self.helper.status(self.control, 200)

    def test_atomic_replace_failure_preserves_previous_state_and_removes_temp(self) -> None:
        self.helper.record_failure(self.control, 100)
        before = (self.control / "recovery-state.env").read_bytes()
        with mock.patch.object(self.helper.os, "replace", side_effect=OSError("injected rename failure")):
            with self.assertRaises(self.helper.ControlError):
                self.helper.record_failure(self.control, 130)
        self.assertEqual((self.control / "recovery-state.env").read_bytes(), before)
        self.assertEqual([path.name for path in self.control.iterdir() if path.name.startswith(".recovery-state.env.tmp.")], [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
