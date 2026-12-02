"""Registry of available LLM providers.

Adding a new cloud or local provider means writing one class that implements
`LLMProvider` and registering it here — nothing else in the agent core
changes. `ollama`, `anthropic`, `deepseek`, `openai`, and `gemini` are
all implemented.
"""

from __future__ import annotations

from .base import LLMProvider, ProviderInfo

PLANNED_PROVIDERS: list[ProviderInfo] = []

_FACTORIES: dict[str, type[LLMProvider]] = {}


def register(name: str, provider_cls: type[LLMProvider]) -> None:
    _FACTORIES[name] = provider_cls


def create_provider(name: str, model: str | None = None) -> LLMProvider:
    if name not in _FACTORIES:
        if name in {p.name for p in PLANNED_PROVIDERS}:
            raise NotImplementedError(f"Provider '{name}' is planned but not yet implemented.")
        raise ValueError(f"Unknown provider '{name}'")
    return _FACTORIES[name](model=model)


def list_providers() -> list[ProviderInfo]:
    implemented = [cls.info for cls in _FACTORIES.values()]
    return implemented + PLANNED_PROVIDERS


def _register_builtin() -> None:
    from .anthropic_provider import AnthropicProvider
    from .deepseek_provider import DeepSeekProvider
    from .gemini_provider import GeminiProvider
    from .ollama_provider import OllamaProvider
    from .openai_compat import OPENAI_COMPAT_PRESETS, make_openai_compat_provider
    from .openai_provider import OpenAIProvider
    from .xone_pro_provider import XoneProProvider

    register("xone_pro", XoneProProvider)
    register("ollama", OllamaProvider)
    register("anthropic", AnthropicProvider)
    register("deepseek", DeepSeekProvider)
    register("openai", OpenAIProvider)
    register("gemini", GeminiProvider)
    for preset in OPENAI_COMPAT_PRESETS:
        register(preset.name, make_openai_compat_provider(preset))


_register_builtin()
