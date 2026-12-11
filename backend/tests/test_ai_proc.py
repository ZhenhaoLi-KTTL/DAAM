import asyncio
import os
import sys
from contextlib import aclosing

import pytest

from backend.ai_runtime import proc
from backend.ai_runtime.providers import Usage, agy_text

pytestmark = pytest.mark.invariant


@pytest.mark.asyncio
async def test_agy_cli_and_parser_with_real_pipes(settings, monkeypatch):
    script = settings.data_dir.parent / "provider.py"
    script.write_text(
        r"""import json, os, sys
assert not os.listdir()
assert os.environ['SYNTHETIC_PROVIDER_SETTING'] == 'retained'
for name in ('DAAM_AUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL',
             'AGY_ADC_AUTH', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'):
    assert name not in os.environ
args = sys.argv[1:]
assert args[args.index('--print-timeout') + 1] == '5s'
assert args[args.index('--output-format') + 1] == 'stream-json'
assert args[args.index('--model') + 1] == 'gemini-4-neon-low'
assert json.loads(args[args.index('--settings') + 1])['toolPermission'] == 'strict'
sys.stderr.buffer.write(b'x' * (1024 * 1024))
sys.stderr.flush()
event = json.loads(sys.stdin.buffer.read())
assert event['event'] == 'user'
prompt = event['message']['content']
assert 'Do not analyze JSON or use tools' in prompt
assert 'Character persona\nYou stay in character.' in prompt
recent = 'Recent conversation\nUser: Morning.\nCompanion: Hello.\nUser: '
assert recent + 'secret chat' * 8192 in prompt
assert prompt.endswith("next reply in plain text, without a speaker label.")
for part in ('Hello ', 'world'):
    print(json.dumps({'event':'step_update', 'step_update':{
        'step_type': 'agent_response', 'text_delta':part}}), flush=True)
print(json.dumps({'event':'result','result':{'status':'SUCCESS','response':'Hello world',
    'usage':{'input_tokens':23,'output_tokens':5}}}), flush=True)
""",
        encoding="utf-8",
    )
    # Replace only the executable/argv prefix; keep the real cwd, pipes, job and timeout.
    original = proc.process_lines

    def synthetic(command, *args):
        return original([sys.executable, str(script), *command[1:]], *args)

    monkeypatch.setattr(proc, "process_lines", synthetic)
    monkeypatch.setenv("SYNTHETIC_PROVIDER_SETTING", "retained")
    for name in (
        "DAAM_AUTH_TOKEN",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GEMINI_BASE_URL",
        "AGY_ADC_AUTH",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
    ):
        monkeypatch.setenv(name, "synthetic-external-credential")
    run = settings.data_dir / "run"
    usage = Usage()
    events = proc.agy_events(
        "fake-agy",
        [
            {"role": "system", "content": "Character persona\nYou stay in character."},
            {"role": "user", "content": "Morning."},
            {"role": "assistant", "content": "Hello."},
            {"role": "user", "content": "secret chat" * 8192},
        ],
        run,
        5,
    )
    async with aclosing(events):
        assert [part async for part in agy_text(events, usage)] == ["Hello ", "world"]
    assert (usage.input_tokens, usage.output_tokens) == (23, 5)
    assert not list(run.iterdir())


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", ["cancel", "timeout", "normal"])
async def test_tree_cleanup_with_inherited_pipes(settings, stop):
    # The grandchild holds stderr/stdout open and a Windows-exclusive file handle.
    # Removing its file immediately after cleanup proves the grandchild has exited.
    run = settings.data_dir / "run"
    marker = settings.data_dir.parent / "child.lock"
    grandchild = (
        "import sys,time; f=open(sys.argv[1],'wb'); print('child ready',flush=True); time.sleep(60)"
    )
    worker = (
        "import subprocess,sys,time; "
        "p=subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]); "
        "time.sleep(0.5 if sys.argv[3]=='normal' else 60)"
    )
    if os.name != "nt" and stop == "normal":
        pytest.skip("Normal-exit Job Object behavior is Windows-specific")
    timeout = 2 if stop == "timeout" else 8
    command = [sys.executable, "-c", worker, grandchild, str(marker), stop]
    async with aclosing(proc.process_lines(command, b"", run, timeout)) as lines:
        assert (await anext(lines)).strip() == b"child ready"
        assert marker.is_file()
        if stop == "cancel":
            pending = asyncio.create_task(anext(lines))
            await asyncio.sleep(0.02)
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
        elif stop == "timeout":
            with pytest.raises(TimeoutError):
                await anext(lines)
        else:
            with pytest.raises(StopAsyncIteration):
                await anext(lines)
    marker.unlink()
    assert not list(run.iterdir())
