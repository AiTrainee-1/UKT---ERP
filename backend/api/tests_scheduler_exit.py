"""
api/scheduler_exit.py: on process exit every scheduler stops before Python shuts the job thread pools, so the log gets no
"RuntimeError: cannot schedule new futures after shutdown" while a running job finishes (seen on every dev autoreload).

Run via: python manage.py test api.tests_scheduler_exit -v 2
"""

import subprocess
import sys
import textwrap
import types
from pathlib import Path
from unittest import mock

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.schedulers.base import STATE_STOPPED
from django.test import SimpleTestCase

from . import scheduler_exit

MODULE_FILE = Path(scheduler_exit.__file__)


class StopAllTests(SimpleTestCase):
    def test_every_started_module_scheduler_is_stopped_and_idle_ones_are_left_alone(self):
        running = BackgroundScheduler(timezone="Asia/Kolkata")
        running.start()
        idle = BackgroundScheduler(timezone="Asia/Kolkata")  # never started
        fake_running = types.ModuleType("fake_sched_running")
        fake_running._scheduler = running
        fake_idle = types.ModuleType("fake_sched_idle")
        fake_idle._scheduler = idle
        fake_none = types.ModuleType("fake_sched_none")
        fake_none._scheduler = None
        try:
            with mock.patch.dict(
                sys.modules,
                {"fake_sched_running": fake_running, "fake_sched_idle": fake_idle, "fake_sched_none": fake_none},
            ):
                self.assertIn(running, scheduler_exit.running_schedulers())
                self.assertNotIn(idle, scheduler_exit.running_schedulers())
                self.assertGreaterEqual(scheduler_exit.stop_all(), 1)
            self.assertEqual(running.state, STATE_STOPPED)
            self.assertEqual(idle.state, STATE_STOPPED)
        finally:
            if running.state != STATE_STOPPED:
                running.shutdown(wait=False)

    def test_one_failing_scheduler_does_not_keep_the_others_running(self):
        good = BackgroundScheduler(timezone="Asia/Kolkata")
        good.start()
        bad = BackgroundScheduler(timezone="Asia/Kolkata")
        bad.start()
        mods = {}
        for name, sched in (("fake_bad", bad), ("fake_good", good)):
            m = types.ModuleType(name)
            m._scheduler = sched
            mods[name] = m
        try:
            with (
                mock.patch.dict(sys.modules, mods),
                mock.patch.object(bad, "shutdown", side_effect=RuntimeError("boom")),
            ):
                scheduler_exit.stop_all()
            self.assertEqual(good.state, STATE_STOPPED)
        finally:
            for s in (good, bad):
                if s.state != STATE_STOPPED:
                    BackgroundScheduler.shutdown(s, wait=False)


class RegisterTests(SimpleTestCase):
    def test_the_exit_hook_is_added_once_per_process(self):
        with mock.patch.object(scheduler_exit, "_registered", False), mock.patch("threading._register_atexit") as hook:
            self.assertTrue(scheduler_exit.register())
            self.assertTrue(scheduler_exit.register())
        hook.assert_called_once_with(scheduler_exit.stop_all)

    def test_too_late_to_register_is_not_an_error(self):
        with (
            mock.patch.object(scheduler_exit, "_registered", False),
            mock.patch("threading._register_atexit", side_effect=RuntimeError),
        ):
            self.assertFalse(scheduler_exit.register())


class ProcessExitTests(SimpleTestCase):
    """A real process: a job still running at exit, another ticking every second. Before the fix every tick during the
    wait logged "cannot schedule new futures after shutdown"; with the hook the log stays clean and the job finishes."""

    SCRIPT = textwrap.dedent(
        """
        import importlib.util, logging, sys, time
        logging.basicConfig(level=logging.ERROR)
        from apscheduler.schedulers.background import BackgroundScheduler
        spec = importlib.util.spec_from_file_location("scheduler_exit", sys.argv[1])
        scheduler_exit = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scheduler_exit)
        holder = type(sys)("holder_module")
        sys.modules["holder_module"] = holder
        holder._scheduler = BackgroundScheduler()
        holder._scheduler.add_job(lambda: (time.sleep(3.5), print("LONG JOB DONE", flush=True)), "date")
        holder._scheduler.add_job(lambda: None, "interval", seconds=1)
        holder._scheduler.start()
        if sys.argv[2] == "hook":
            scheduler_exit.register()
        time.sleep(0.5)
        """
    )

    def run_child(self, mode: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-c", self.SCRIPT, str(MODULE_FILE), mode], capture_output=True, text=True, timeout=60
        )

    def test_without_the_hook_the_error_appears_and_with_it_the_log_is_clean(self):
        before = self.run_child("none")
        self.assertIn(
            "cannot schedule new futures after", before.stderr
        )  # "after shutdown" or "after interpreter shutdown"
        after = self.run_child("hook")
        self.assertNotIn("cannot schedule new futures after", after.stderr)
        self.assertNotIn("Error submitting job", after.stderr)
        # the running job was not cut short
        self.assertIn("LONG JOB DONE", after.stdout)
        self.assertEqual(after.returncode, 0)
