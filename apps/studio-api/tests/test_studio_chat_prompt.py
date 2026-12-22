"""What the Studio's system prompt tells the agent to do before it scores."""

from __future__ import annotations

from agentic_odi_studio_api.studio import chat


def test_the_system_prompt_puts_three_questions_before_a_score() -> None:
    #: #596 refuses a bare number at the write; the prompt is what makes the agent
    #: ask instead of being refused, and name the person's answer as the source.
    assert "three questions" in chat.SYSTEM_PROMPT
    assert "never answer your own question" in chat.SYSTEM_PROMPT


def test_the_system_prompt_asks_for_a_job_statement_not_a_transcript() -> None:
    #: The prompt carries the rewrite rule; the service carries the deterministic
    #: backstop, so a conversational sentence never lands as the stored job name.
    assert "[Verb] + [Object] + [Contextual Clarifier]" in chat.SYSTEM_PROMPT
    assert "Pass on life lessons to children" in chat.SYSTEM_PROMPT
    assert "instead of copying a conversational sentence verbatim" in chat.SYSTEM_PROMPT
    assert "keep an already-formatted statement as-is" in chat.SYSTEM_PROMPT


def test_the_system_prompt_separates_a_detail_action_from_an_intent() -> None:
    #: A card action either comes back as a message or opens the record beside
    #: the thread. The catalog carries the types; the prompt carries the contract.
    assert "`detail`" in chat.SYSTEM_PROMPT
    assert "right-hand panel" in chat.SYSTEM_PROMPT
    assert "sends nothing" in chat.SYSTEM_PROMPT
