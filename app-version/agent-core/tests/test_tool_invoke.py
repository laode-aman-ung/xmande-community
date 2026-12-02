"""The agent calls every tool with the model's arguments object; Tool.invoke must hand it to
both tool styles — `run(self, arguments)` and `run(self, a, b, ...)` / `run(self, **kwargs)`.
Before invoke existed, the second style raised TypeError on every Assistant call."""

from __future__ import annotations

import importlib
import inspect
import json
import pkgutil
from typing import Any

import pytest

import xone_agent.tools as tools_pkg
from xone_agent.agent import Agent
from xone_agent.llm.base import Done, ToolCall, ToolCallEvent, ToolResultEvent
from xone_agent.tools.base import Tool


class DictTool(Tool):
    name = "dict_tool"
    description = ""
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, arguments: dict[str, Any]) -> str:
        return json.dumps(arguments, sort_keys=True)


class NamedTool(Tool):
    name = "named_tool"
    description = ""
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, topic: str, scope: str = "global") -> str:  # type: ignore[override]
        return f"{topic}|{scope}"


class KwargsTool(Tool):
    name = "kwargs_tool"
    description = ""
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, **kwargs: Any) -> str:  # type: ignore[override]
        return json.dumps(kwargs, sort_keys=True)


async def test_invoke_dispatches_to_both_tool_styles():
    assert await DictTool().invoke({"a": 1}) == '{"a": 1}'
    assert await DictTool().invoke(None) == "{}"
    assert await NamedTool().invoke({"topic": "deploy"}) == "deploy|global"
    assert await NamedTool().invoke({"topic": "deploy", "scope": "workspace", "extra": 1}) == "deploy|workspace"
    assert await NamedTool().invoke({}) == "Error: missing required argument 'topic'."
    assert await KwargsTool().invoke({"x": 1}) == '{"x": 1}'
    assert await KwargsTool().invoke({}) == "{}"


def _all_tool_classes() -> list[type[Tool]]:
    found: list[type[Tool]] = []
    for mod_info in pkgutil.iter_modules(tools_pkg.__path__):
        mod = importlib.import_module(f"xone_agent.tools.{mod_info.name}")
        for _, cls in inspect.getmembers(mod, inspect.isclass):
            if issubclass(cls, Tool) and cls is not Tool and cls.__module__ == mod.__name__ and not inspect.isabstract(cls):
                found.append(cls)
    return found


@pytest.mark.parametrize("cls", _all_tool_classes(), ids=lambda c: c.__name__)
def test_named_parameter_tools_match_their_schema(cls: type[Tool]):
    """A tool that takes named parameters only works if the model is told to send those keys:
    each required parameter of run() must be a property in the tool's JSON schema."""
    params = [p for name, p in inspect.signature(cls.run).parameters.items() if name != "self"]
    if [p.name for p in params] == ["arguments"]:
        return
    schema = getattr(cls, "parameters", None)
    if not isinstance(schema, dict):
        pytest.skip("schema built per instance")
    properties = set((schema.get("properties") or {}).keys())
    required_named = [
        p.name
        for p in params
        if p.default is inspect.Parameter.empty
        and p.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
    ]
    assert set(required_named) <= properties, f"{cls.__name__}: run() needs {required_named}, schema has {sorted(properties)}"


async def test_smarthome_control_works_when_the_assistant_calls_it():
    from xone_agent.tools.smarthome_tools import SmartHomeControlTool

    class _Provider:
        calls = 0

        async def stream_chat(self, messages, tools, system=None):
            _Provider.calls += 1
            if _Provider.calls == 1:
                yield ToolCallEvent(
                    tool_call=ToolCall(
                        id="c1",
                        name="smarthome_control",
                        arguments={"domain": "lock", "service": "unlock", "entity_id": "lock.front_door"},
                    )
                )
                yield Done(stop_reason="tool_use")
            else:
                yield Done(stop_reason="end_turn")

    agent = Agent(provider=_Provider(), tools=[SmartHomeControlTool(user_id=1)])
    results = [e async for e in agent.run([], "buka kunci pintu depan") if isinstance(e, ToolResultEvent)]
    assert results, "the tool never ran"
    assert "Tool error" not in results[0].result
    staged = json.loads(results[0].result)
    assert staged["ui_action"] == "smarthome_control" and staged["entity_id"] == "lock.front_door"
