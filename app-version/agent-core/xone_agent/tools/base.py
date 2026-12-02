"""Tool ABC. Every tool exposes a JSON-schema spec and an async runner."""

from __future__ import annotations

import inspect
from abc import ABC, abstractmethod
from typing import Any

from ..llm.base import ToolSpec


class Tool(ABC):
    name: str
    description: str
    parameters: dict[str, Any]

    def spec(self) -> ToolSpec:
        return ToolSpec(name=self.name, description=self.description, parameters=self.parameters)

    @abstractmethod
    async def run(self, arguments: dict[str, Any]) -> str:
        """Execute the tool and return its result as text fed back to the model."""
        raise NotImplementedError

    async def invoke(self, arguments: dict[str, Any] | None) -> str:
        """Run the tool with the model's arguments object — the one way the agent calls tools.

        Tools are written in two styles: `run(self, arguments)` taking the whole dict, or
        `run(self, topic, content, ...)` / `run(self, **kwargs)` taking named parameters.
        Calling the second style with the dict raised TypeError, so those tools failed
        whenever the Assistant used them. This hands each style what it expects: named
        parameters get the matching keys (unknown keys are dropped instead of crashing),
        and a missing required one comes back as a plain error the model can fix.
        """
        args = dict(arguments) if isinstance(arguments, dict) else {}
        params = [p for p in inspect.signature(self.run).parameters.values()]
        if [p.name for p in params] == ["arguments"]:
            return await self.run(args)
        if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params):
            named = {p.name for p in params if p.kind is not inspect.Parameter.VAR_KEYWORD}
            missing = [p.name for p in params if p.name in named and p.default is inspect.Parameter.empty and p.name not in args]
            if missing:
                return f"Error: missing required argument '{missing[0]}'."
            return await self.run(**args)
        accepted = {
            p.name
            for p in params
            if p.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
        }
        for p in params:
            if p.name in accepted and p.default is inspect.Parameter.empty and p.name not in args:
                return f"Error: missing required argument '{p.name}'."
        return await self.run(**{k: v for k, v in args.items() if k in accepted})
