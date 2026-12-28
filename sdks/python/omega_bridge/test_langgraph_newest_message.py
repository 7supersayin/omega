"""A checkpoint frame says where the messages of its state end: how many there are and the newest one's id, never a message.

Calls the adapter's helper and the frame's validation directly, so this needs neither LangGraph nor a loopback child.
"""
from __future__ import annotations

from types import SimpleNamespace
import unittest

from omega_bridge import registry
from omega_bridge.adapters import langgraph as adapter

GRAPH = SimpleNamespace(get_subgraphs=lambda: [("desk", object())])
HUMAN = SimpleNamespace(type="human", content="Where is my parcel?", id="m1")
REPLY = {"type": "ai", "content": "On its way.", "id": "run--019f-0"}


class NewestMessage(unittest.TestCase):
    def test_a_message_object_or_a_plain_one_gives_the_count_and_the_id(self):
        self.assertEqual(adapter._newest_message(GRAPH, {"messages": [HUMAN]}, ("answer",)), {"messages": {"count": 1, "newest": "m1"}})
        self.assertEqual(adapter._newest_message(GRAPH, {"messages": [HUMAN, REPLY], "ui": []}, ("answer",)), {"messages": {"count": 2, "newest": "run--019f-0"}})

    def test_a_state_that_ends_with_no_nameable_message_gives_nothing(self):
        for values in (None, [], [HUMAN], {}, {"messages": None}, {"messages": []}, {"messages": "hello"}, {"messages": {"m1": HUMAN}},
                       {"messages": [HUMAN, SimpleNamespace(content="x", id=None)]}, {"messages": [{"content": "x"}]}, {"messages": [{"id": 7}]},
                       {"messages": [{"id": ""}]}, {"messages": [{"id": "a\nb"}]}, {"messages": [{"id": "x" * 201}]}, {"messages": ["hello"]}):
            with self.subTest(values=values):
                self.assertEqual(adapter._newest_message(GRAPH, values, ("answer",)), {})

    def test_a_step_after_it_that_is_a_graph_of_its_own_takes_no_edit(self):
        for following, said in ((("desk",), {"edit": False}), (("answer", "desk"), {"edit": False}), (("answer",), {}), ((), {})):
            with self.subTest(following=following):
                self.assertEqual(adapter._newest_message(GRAPH, {"messages": [HUMAN]}, following), {"messages": {"count": 1, "newest": "m1", **said}})
        self.assertEqual(registry.validate_frame({"kind": "checkpoint", "checkpointId": "sdk-1", "next": ["desk"], "messages": {"count": 1, "newest": "m1", "edit": False}})[0], "checkpoint")

    def test_the_frame_is_valid_and_holds_no_content(self):
        frame = {"kind": "checkpoint", "checkpointId": "sdk-1", "next": ["desk"], **adapter._newest_message(GRAPH, {"messages": [HUMAN, REPLY]}, ("answer",))}
        self.assertEqual(registry.validate_frame(frame), ("checkpoint", {key: value for key, value in frame.items() if key != "kind"}))
        self.assertNotIn("On its way", repr(frame))

    def test_a_frame_that_says_it_otherwise_is_refused(self):
        frame = {"kind": "checkpoint", "checkpointId": "sdk-1", "next": []}
        for messages in (None, {}, {"count": 3}, {"count": 0, "newest": "m1"}, {"count": True, "newest": "m1"}, {"count": 3, "newest": ""},
                         {"count": 3, "newest": "a\nb"}, {"count": 3, "newest": "x" * 201}, {"count": 3, "newest": "m1", "edit": True}, {"count": 3, "newest": "m1", "edit": 0}, {"count": 3, "newest": "m1", "content": "On its way."}):
            with self.subTest(messages=messages), self.assertRaises(Exception):
                registry.validate_frame({**frame, "messages": messages})


if __name__ == "__main__":
    unittest.main()
