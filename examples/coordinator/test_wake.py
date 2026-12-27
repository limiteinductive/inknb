import unittest
from types import SimpleNamespace
from unittest.mock import patch

import wake


class FreshSessionTest(unittest.TestCase):
    def setUp(self):
        self.arguments = SimpleNamespace(space="example", thread="thread:one", t3="t3")
        self.payload = {"requestId": "request", "to": "codex:thread:one"}
        self.project = {"chatReset": {
            "id": "request", "agentId": "codex:thread:one", "status": "pending",
        }}

    @patch("wake.subprocess.run")
    @patch("wake.project_call")
    def test_only_routes_matching_requests_once(self, call, run):
        call.return_value = self.project
        run.return_value.returncode = 0
        self.assertTrue(wake.fresh_session(self.arguments, self.payload))
        command = run.call_args.args[0]
        self.assertEqual(command[:-1], ["t3", "thread", "send", "--fresh", "--", "thread:one"])
        self.assertIn("codex:thread:one", command[-1])
        call.assert_called_with(self.arguments, "project_chat_reset_result", requestId="request",
                                callerAgentId="codex:thread:one", started=True)
        self.project["chatReset"]["status"] = "started"
        self.assertFalse(wake.fresh_session(self.arguments, self.payload))
        self.project["chatReset"]["status"] = "pending"
        self.assertFalse(wake.fresh_session(self.arguments, {**self.payload, "requestId": "old"}))
        self.assertFalse(wake.fresh_session(self.arguments, {**self.payload, "to": "codex:two"}))
        run.assert_called_once()

    @patch("wake.subprocess.run")
    @patch("wake.project_call")
    def test_rejection_reported_without_sending_a_normal_message(self, call, run):
        call.return_value = self.project
        run.return_value.returncode = 1
        self.assertFalse(wake.fresh_session(self.arguments, self.payload))
        run.assert_called_once()
        call.assert_called_with(self.arguments, "project_chat_reset_result", requestId="request",
                                callerAgentId="codex:thread:one", started=False)
