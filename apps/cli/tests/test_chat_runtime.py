"""Runtime tests for the interactive chat loop and command handlers."""

from __future__ import annotations

import asyncio
import io
from types import SimpleNamespace
from typing import Any

import pytest
import typer
from agentic_odi_cli import chat


def _config() -> chat.ChatConfig:
    return chat.ChatConfig(
        base_url="http://localhost:8001/v1",
        api_key="local",
        model="test-model",
        mcp_url="http://localhost:8000/mcp",
    )


def _chunk(
    content: str | None = None,
    tool_calls: list[Any] | None = None,
    *,
    reasoning_content: str | None = None,
    reasoning: str | None = None,
) -> Any:
    delta = SimpleNamespace(
        content=content,
        tool_calls=tool_calls,
        reasoning_content=reasoning_content,
        reasoning=reasoning,
    )
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta)])


class _FakeStream:
    def __init__(self, chunks: list[Any]) -> None:
        self._chunks = list(chunks)

    def __aiter__(self) -> _FakeStream:
        return self

    async def __anext__(self) -> Any:
        if not self._chunks:
            raise StopAsyncIteration
        return self._chunks.pop(0)


class _Completions:
    def __init__(
        self, streams: list[_FakeStream] | None = None, error: Exception | None = None
    ) -> None:
        self._streams = list(streams or [])
        self._error = error

    async def create(self, **kwargs: Any) -> _FakeStream:
        if self._error is not None:
            raise self._error
        return self._streams.pop(0)


class _FakeLLM:
    instances: list[_FakeLLM] = []

    def __init__(self, streams, error=None, **kwargs: Any) -> None:
        self.chat = SimpleNamespace(completions=_Completions(streams, error))
        self.closed = False
        _FakeLLM.instances.append(self)

    async def close(self) -> None:
        self.closed = True


class _FakeMCP:
    def __init__(self, tools: list[Any] | None = None, fail_list: bool = False) -> None:
        self._tools = tools or []
        self._fail_list = fail_list
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __aenter__(self) -> _FakeMCP:
        return self

    async def __aexit__(self, *exc: Any) -> bool:
        return False

    async def list_tools(self) -> list[Any]:
        if self._fail_list:
            raise RuntimeError("no tools")
        return self._tools

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        self.calls.append((name, arguments))
        return SimpleNamespace(content=[SimpleNamespace(text="ok")])


def _tool(name: str = "get_jobs") -> Any:
    return SimpleNamespace(
        name=name,
        description="List jobs",
        input_schema={"type": "object", "properties": {}},
    )


def _inputs(values: list[Any]):
    iterator = iter(values)

    def _input(prompt: str = "") -> str:
        value = next(iterator)
        if isinstance(value, BaseException):
            raise value
        return value

    return _input


def _install(
    monkeypatch,
    *,
    inputs: list[Any],
    streams: list[_FakeStream] | None = None,
    error: Exception | None = None,
    mcp: _FakeMCP | None = None,
) -> None:
    _FakeLLM.instances = []
    monkeypatch.setattr(chat, "Client", lambda url: mcp or _FakeMCP([_tool()]))
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeLLM(streams, error, **kwargs))
    monkeypatch.setattr("builtins.input", _inputs(inputs))


def test_run_chat_streams_a_reply_and_says_goodbye(monkeypatch, capsys) -> None:
    _install(
        monkeypatch,
        inputs=["/help", "", "hello", "/exit"],
        streams=[_FakeStream([_chunk("Hi "), _chunk("there")])],
    )

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "Hi there" in output
    assert "Commands:" in output
    assert "Goodbye." in output


def test_run_chat_handles_eof(monkeypatch, capsys) -> None:
    _install(monkeypatch, inputs=[EOFError()])

    assert asyncio.run(chat._run_chat(_config())) == 0
    assert "Goodbye." in capsys.readouterr().out


def test_run_chat_continues_after_keyboard_interrupt(monkeypatch, capsys) -> None:
    _install(monkeypatch, inputs=[KeyboardInterrupt(), "/exit"])

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "Use /exit to quit." in output
    assert "Goodbye." in output


def test_run_chat_prints_no_response_for_empty_replies(monkeypatch, capsys) -> None:
    _install(
        monkeypatch,
        inputs=["hello", "/exit"],
        streams=[
            _FakeStream(
                [
                    SimpleNamespace(choices=[]),
                    SimpleNamespace(choices=[SimpleNamespace(delta=None)]),
                    _chunk(None),
                ]
            )
        ],
    )

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "(no response)" in output
    assert "Goodbye." in output


def test_run_chat_reports_turn_errors_and_keeps_running(monkeypatch, capsys) -> None:
    _install(monkeypatch, inputs=["hello", "/exit"], error=RuntimeError("model down"))

    assert asyncio.run(chat._run_chat(_config())) == 0

    captured = capsys.readouterr()
    assert "Error: model down" in captured.err
    assert "Goodbye." in captured.out


def test_run_chat_returns_zero_when_mcp_fails_but_llm_available(monkeypatch, capsys) -> None:
    """MCP failure is a warning, not a fatal error — REPL still starts."""
    _install(monkeypatch, inputs=[EOFError()], mcp=_FakeMCP(fail_list=True))

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "MCP unavailable" in output or "mcp" in output.lower()
    assert _FakeLLM.instances[0].closed is True


def test_run_chat_wraps_keyboard_interrupt(monkeypatch, capsys) -> None:
    def _interrupt(coro):
        coro.close()
        raise KeyboardInterrupt()

    monkeypatch.setattr(chat.asyncio, "run", _interrupt)

    chat.run_chat(_config())

    assert "Goodbye." in capsys.readouterr().out


def test_run_chat_raises_typer_exit_for_failed_runs(monkeypatch) -> None:
    def _failed(coro):
        coro.close()
        return 1

    monkeypatch.setattr(chat.asyncio, "run", _failed)

    with pytest.raises(typer.Exit) as exc_info:
        chat.run_chat(_config())

    assert exc_info.value.exit_code == 1


def test_tool_commands_report_an_empty_tool_list(capsys) -> None:
    session = SimpleNamespace(tool_names=[], clear=lambda: None)

    assert chat.handle_command("/tools", session) == "handled"
    assert "No tools loaded." in capsys.readouterr().out


def test_call_tool_rejects_malformed_arguments() -> None:
    session = chat.ChatSession(_config(), SimpleNamespace(), _FakeMCP())

    invalid = {"function": {"name": "get_jobs", "arguments": "not json"}}
    non_object = {"function": {"name": "get_jobs", "arguments": "[]"}}

    assert asyncio.run(session._call_tool(invalid)).startswith("Error: invalid JSON")
    assert asyncio.run(session._call_tool(non_object)).startswith("Error: arguments")


def test_call_tool_reports_mcp_failures() -> None:
    class _BrokenMCP(_FakeMCP):
        async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
            raise RuntimeError("exploded")

    session = chat.ChatSession(_config(), SimpleNamespace(), _BrokenMCP())

    result = asyncio.run(session._call_tool({"function": {"name": "get_jobs", "arguments": "{}"}}))

    assert result == "Error calling get_jobs: exploded"


def test_call_tool_invokes_the_on_tool_callback() -> None:
    seen: list[tuple[str, dict[str, Any]]] = []
    session = chat.ChatSession(
        _config(),
        SimpleNamespace(),
        _FakeMCP(),
        on_tool=lambda name, arguments: seen.append((name, arguments)),
    )

    asyncio.run(session._call_tool({"function": {"name": "get_jobs", "arguments": '{"a": 1}'}}))

    assert seen == [("get_jobs", {"a": 1})]


def test_print_tool_truncates_long_arguments(capsys) -> None:
    chat._print_tool("add_job", {"name": "x" * 200})

    error = capsys.readouterr().err
    assert "..." in error
    assert len(error.split("add_job", 1)[1].strip()) <= 101


def test_stream_completion_ignores_malformed_chunks() -> None:
    session = chat.ChatSession(_config(), SimpleNamespace(), _FakeMCP())
    session.openai_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=_Completions(
                [
                    _FakeStream(
                        [
                            SimpleNamespace(choices=[]),
                            SimpleNamespace(choices=[SimpleNamespace(delta=None)]),
                            _chunk("ok"),
                        ]
                    )
                ]
            )
        )
    )

    content, tool_calls = asyncio.run(session._stream_completion(None))

    assert content == "ok"
    assert tool_calls == {}


def test_tool_result_text_falls_back_to_the_raw_result() -> None:
    assert chat._tool_result_text("raw") == "raw"
    assert (
        chat._tool_result_text(
            SimpleNamespace(content=[SimpleNamespace(text="a"), SimpleNamespace(text=None)])
        )
        == "a"
    )


def test_repl_starts_with_mcp_failure(monkeypatch, capsys) -> None:
    """REPL starts and returns 0 even when the MCP server is unreachable."""

    class _FailingMCP:
        """Context manager that raises on entry, simulating an unreachable MCP server."""

        async def __aenter__(self) -> _FailingMCP:
            raise OSError("connection refused")

        async def __aexit__(self, *exc: object) -> bool:
            return False

        async def list_tools(self) -> list[object]:
            raise OSError("connection refused")

        async def call_tool(self, name: str, arguments: dict) -> object:
            raise OSError("connection refused")

    _FakeLLM.instances = []
    monkeypatch.setattr(chat, "Client", lambda url: _FailingMCP())
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeLLM([], None, **kwargs))
    monkeypatch.setattr("builtins.input", _inputs([EOFError()]))

    result = asyncio.run(chat._run_chat(_config()))

    assert result == 0

    output = capsys.readouterr().out
    # Should contain a warning about MCP being unavailable
    assert "mcp" in output.lower() or "unavailable" in output.lower() or "offline" in output.lower()


class _FakeOut(io.StringIO):
    """A stream that can claim to be a terminal, so the hint can be tested."""

    encoding = "utf-8"

    def __init__(self, *, tty: bool) -> None:
        super().__init__()
        self._tty = tty

    def isatty(self) -> bool:
        return self._tty


def test_stream_completion_reports_reasoning_without_mixing_it_into_the_answer() -> None:
    session = chat.ChatSession(_config(), SimpleNamespace(), _FakeMCP())
    session.openai_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=_Completions(
                [
                    _FakeStream(
                        [
                            _chunk(reasoning_content="weighing "),
                            _chunk(reasoning="the options"),
                            _chunk("Done."),
                        ]
                    )
                ]
            )
        )
    )
    seen: list[str] = []

    content, tool_calls = asyncio.run(session._stream_completion(None, seen.append))

    assert content == "Done."
    assert tool_calls == {}
    assert "".join(seen) == "weighing the options"


def test_ask_shows_thinking_but_stores_only_the_answer() -> None:
    session = chat.ChatSession(
        _config(), SimpleNamespace(), _FakeMCP(), connection_state=chat.ConnectionState(llm_ok=True)
    )
    session.openai_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=_Completions(
                [_FakeStream([_chunk(reasoning_content="checking the canvas"), _chunk("Done.")])]
            )
        )
    )
    seen: list[str] = []

    reply = asyncio.run(session.ask("hi", on_reasoning=seen.append))

    assert reply == "Done."
    assert seen == ["checking the canvas"]
    # The thinking is not part of the answer, and never replayed as history.
    assert session.messages[-1] == {"role": "assistant", "content": "Done."}


def test_run_chat_prints_the_models_thinking_separately_from_the_answer(
    monkeypatch, capsys
) -> None:
    _install(
        monkeypatch,
        inputs=["hello", "/exit"],
        streams=[
            _FakeStream(
                [
                    _chunk(reasoning_content="weighing the options"),
                    _chunk("Done."),
                ]
            )
        ],
    )

    assert asyncio.run(chat._run_chat(_config())) == 0

    captured = capsys.readouterr()
    assert "thinking" in captured.err
    assert "weighing the options" in captured.err
    assert "weighing the options" not in captured.out
    assert "Done." in captured.out


def test_the_thinking_hint_is_only_written_to_a_terminal() -> None:
    terminal = _FakeOut(tty=True)
    assert chat._show_thinking_hint(terminal) is True
    assert "thinking" in terminal.getvalue()

    piped = _FakeOut(tty=False)
    assert chat._show_thinking_hint(piped) is False
    assert piped.getvalue() == ""


def test_the_thinking_hint_is_erased_before_the_answer() -> None:
    terminal = _FakeOut(tty=True)

    chat._show_thinking_hint(terminal)
    chat._clear_thinking_hint(terminal)

    # The hint sits on the prompt line; clearing rewrites that line in place
    # rather than leaving "thinking…" above the reply forever.
    assert terminal.getvalue().count("\x1b[2K") == 2


def test_repl_sends_nudge_when_llm_not_connected() -> None:
    """ChatSession.ask returns a nudge string when llm_ok is False, without calling OpenAI."""
    conn = chat.ConnectionState(llm_ok=False)
    session = chat.ChatSession(
        _config(),
        SimpleNamespace(),  # openai_client — must NOT be called
        _FakeMCP(),
        connection_state=conn,
    )

    result = asyncio.run(session.ask("hello"))

    assert result == "No model connected. Type /connect to set one up."
    # The messages list should be unchanged (nudge doesn't add to history)
    assert len(session.messages) == 1
    assert session.messages[0]["role"] == "system"


def test_run_chat_refreshes_journey_state_after_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    async def fake_load(backend: Any) -> None:
        calls.append("load")
        return None

    monkeypatch.setattr("agentic_odi_cli.chat_autocomplete.load_journey_state", fake_load)
    _install(monkeypatch, streams=[_FakeStream([_chunk("hi")])], inputs=["hello", "/exit"])

    exit_code = asyncio.run(chat._run_chat(_config()))

    assert exit_code == 0
    assert len(calls) == 2


def test_try_connect_mcp_uses_the_shared_token_transport(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    token_file = tmp_path / "studio-token"
    token_file.write_text("tok123\n", encoding="utf-8")
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(token_file))
    transports: list[Any] = []

    def _client(transport: Any) -> _FakeMCP:
        transports.append(transport)
        return _FakeMCP([_tool()])

    monkeypatch.setattr(chat, "Client", _client)

    client, tools, error = asyncio.run(chat._try_connect_mcp("http://127.0.0.1:8000/mcp"))

    assert error is None
    assert len(tools) == 1
    assert isinstance(client, _FakeMCP)
    assert len(transports) == 2
    for transport in transports:
        assert str(transport.url) == "http://127.0.0.1:8000/mcp"
        assert transport.headers == {"Authorization": "Bearer tok123"}


def test_run_chat_enters_mcp_client_on_repl_loop_and_closes_on_exit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, int]] = []
    repl_loop_id: list[int] = []

    class _TrackedMCP(_FakeMCP):
        def __init__(self, tools: list[Any] | None = None) -> None:
            super().__init__(tools)
            self.entered = False
            self.exited = False

        async def __aenter__(self) -> _TrackedMCP:
            self.entered = True
            self.enter_loop_id = id(asyncio.get_running_loop())
            events.append(("enter", self.enter_loop_id))
            return self

        async def __aexit__(self, *exc: Any) -> bool:
            self.exited = True
            events.append(("exit", id(asyncio.get_running_loop())))
            return False

        async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
            assert self.entered and not self.exited
            repl_loop_id.append(id(asyncio.get_running_loop()))
            assert self.enter_loop_id == repl_loop_id[-1]
            return await super().call_tool(name, arguments)

    created: list[_TrackedMCP] = []

    def _client(transport: Any) -> _TrackedMCP:
        c = _TrackedMCP([_tool()])
        created.append(c)
        return c

    tool_call_delta = SimpleNamespace(
        index=0,
        id="call_1",
        function=SimpleNamespace(name="get_jobs", arguments="{}"),
    )
    streams = [
        _FakeStream([_chunk(tool_calls=[tool_call_delta])]),
        _FakeStream([_chunk("Done.")]),
    ]
    _FakeLLM.instances = []
    monkeypatch.setattr(chat, "Client", _client)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeLLM(streams, **kwargs))
    monkeypatch.setattr("builtins.input", _inputs(["list jobs", "/exit"]))

    assert asyncio.run(chat._run_chat(_config())) == 0
    # created[0] is the discovery probe, created[1] is the session client.
    assert len(created) == 2
    assert created[1].entered is True
    assert created[1].exited is True
    assert created[1].calls == [("get_jobs", {})]
    assert len(repl_loop_id) == 1
    assert ("enter", repl_loop_id[0]) in events
    assert ("exit", repl_loop_id[0]) in events


def test_run_chat_reconnects_mcp_on_repl_loop_and_closes_previous_client(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    from fastmcp.client.transports import SSETransport

    token_file = tmp_path / "studio-token"
    token_file.write_text("tok123\n", encoding="utf-8")
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(token_file))

    clients: list[tuple[Any, _TrackedMCP]] = []

    class _TrackedMCP(_FakeMCP):
        def __init__(self, tools: list[Any] | None = None) -> None:
            super().__init__(tools)
            self.entered = False
            self.exited = False
            self.enter_loop_id: int | None = None
            self.exit_loop_id: int | None = None

        async def __aenter__(self) -> _TrackedMCP:
            self.entered = True
            self.enter_loop_id = id(asyncio.get_running_loop())
            return self

        async def __aexit__(self, *exc: Any) -> bool:
            self.exited = True
            self.exit_loop_id = id(asyncio.get_running_loop())
            return False

        async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
            assert self.entered and not self.exited
            assert self.enter_loop_id == id(asyncio.get_running_loop())
            return await super().call_tool(name, arguments)

    def _client(transport: Any) -> _TrackedMCP:
        c = _TrackedMCP([_tool("get_jobs"), _tool("get_steps")])
        clients.append((transport, c))
        return c

    tool_call_delta = SimpleNamespace(
        index=0,
        id="call_2",
        function=SimpleNamespace(name="get_steps", arguments="{}"),
    )
    streams = [
        _FakeStream([_chunk(tool_calls=[tool_call_delta])]),
        _FakeStream([_chunk("Reconnected ok.")]),
    ]
    _FakeLLM.instances = []
    monkeypatch.setattr(chat, "Client", _client)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeLLM(streams, **kwargs))
    monkeypatch.setattr(
        "builtins.input",
        _inputs(["/mcp http://127.0.0.1:9000/sse", "check steps", "/exit"]),
    )

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "MCP reconnected: http://127.0.0.1:9000/sse (2 tools)" in output

    # 0,1 = startup probe+client; 2,3 = reconnect probe+client
    assert len(clients) == 4
    startup_client = clients[1][1]
    reconnect_transport, reconnect_client = clients[3]
    assert isinstance(reconnect_transport, SSETransport)
    assert reconnect_transport.headers == {"Authorization": "Bearer tok123"}
    assert startup_client.exited is True
    assert reconnect_client.entered is True
    assert reconnect_client.exited is True
    assert startup_client.enter_loop_id == reconnect_client.enter_loop_id
    assert startup_client.exit_loop_id == reconnect_client.enter_loop_id
    assert reconnect_client.calls == [("get_steps", {})]


def test_run_chat_failed_mcp_reconnect_preserves_existing_client(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    clients: list[_TrackedMCP] = []

    class _TrackedMCP(_FakeMCP):
        def __init__(self, tools: list[Any] | None = None, *, fail_list: bool = False) -> None:
            super().__init__(tools, fail_list=fail_list)
            self.entered = False
            self.exited = False

        async def __aenter__(self) -> _TrackedMCP:
            self.entered = True
            return self

        async def __aexit__(self, *exc: Any) -> bool:
            self.exited = True
            return False

        async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
            assert self.entered and not self.exited
            return await super().call_tool(name, arguments)

    def _client(transport: Any) -> _TrackedMCP:
        fail = "bad-server" in str(getattr(transport, "url", transport))
        c = _TrackedMCP([_tool()], fail_list=fail)
        clients.append(c)
        return c

    tool_call_delta = SimpleNamespace(
        index=0,
        id="call_3",
        function=SimpleNamespace(name="get_jobs", arguments="{}"),
    )
    streams = [
        _FakeStream([_chunk(tool_calls=[tool_call_delta])]),
        _FakeStream([_chunk("Still working.")]),
    ]
    _FakeLLM.instances = []
    monkeypatch.setattr(chat, "Client", _client)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeLLM(streams, **kwargs))
    monkeypatch.setattr(
        "builtins.input",
        _inputs(["/mcp http://bad-server:9000/mcp", "still works", "/exit"]),
    )

    assert asyncio.run(chat._run_chat(_config())) == 0

    output = capsys.readouterr().out
    assert "Failed to connect to MCP at http://bad-server:9000/mcp" in output
    startup_client = clients[1]
    assert startup_client.calls == [("get_jobs", {})]
    assert startup_client.exited is True
