# Command Code

Run [Command Code](https://commandcode.ai) in :3 Code with your Command Code account. Command Code is an early-access provider, so it is off until you turn it on.

## Set up Command Code

1. Install the Command Code CLI on the server machine:
   ```bash
   npm i -g command-code
   ```
   On Windows the command is `cmdc`, because `cmd` is the Windows shell.
2. Sign in with `cmd login` (Windows: `cmdc login`), or set `COMMAND_CODE_API_KEY` in the instance's environment variables (mark it as sensitive).
3. Open **Settings → Providers**, enable **Command Code**, and refresh. Set **Binary path** if the CLI isn't on `PATH`.

## Models and effort

- **Models**: Listed from your Command Code account. **Default** uses the model the CLI picks for you.
- **Effort**: The effort selector appears next to the model for every Command Code model. Models that don't support effort ignore it.

## Permission modes

- **Supervised**: Every edit and command asks for your approval.
- **Full access**: Runs edits and commands without prompts.

Turn on the plan toggle to have Command Code plan before it changes anything.

## Usage limits

Command Code reads its API key from `COMMAND_CODE_API_KEY` or `~/.commandcode/auth.json` to report your plan's limits. Until you allow usage access for Command Code in **Settings → Providers → Usage access**, :3 Code doesn't read either to fetch usage limits.

Once allowed, **Usage → Limits** shows your 5-hour and weekly windows, plus a daily window when your plan has one, and a monthly window for recognized subscription plans. Pay-as-you-go accounts don't have these windows and show no limits.
