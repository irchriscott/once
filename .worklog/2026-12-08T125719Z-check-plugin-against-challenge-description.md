# Check the plugin against the challenge description

**Their words:**

> Just to confirm, here is the challenge description:
>
> Build a Claude Code plugin that learns your project as you work, notices when something stops being true, and brings back the right thing at the moment it matters. Every project has its own way of doing things: its names, its rules, the decisions behind them, the mistakes already made. Today your coding agent forgets all of it when the session ends, so it starts from zero every morning. By the end of the hackathon, your agent should need you less than it did at kick-off. Solo, with Claude Code, five days to submit.
>
> What you'll build
> Your coding agent forgets what you tell it. Rules that outlive their reason, commands that changed, rules in the wrong folder, and rules it breaks anyway. Build the plugin that makes it learn on the job, so you never say it twice. A few places you could start.
>
> * A memory that keeps who agreed what, when, and why.
> * A rule that ends by itself once the release ships.
> * A block on the command your agent keeps running against the rules.

**What I did:**

- I read the description against the code and the test list, phrase by phrase, and told them where each part is covered and where it is thin.
- The second starting point, a rule that ends once the release ships, had code (`until: tag-exists`) but no test. I added one to `solution/tests/once.test.mjs`. I ran the suite: 33 of 33 pass.
- I told them what the description asks for that the plugin does not do: it keeps what the person says and what failures show, it does not study the code by itself to learn names or habits.

**Files changed:**

- `solution/tests/once.test.mjs`

**Where it stands:**

Not finished. The plugin matches the description on paper and in its tests, but it has still not run in a real Claude Code session (the `claude` command on this machine is not signed in) or on macOS or Linux. Nothing is committed or pushed. Waiting for them on: signing in for a live trial, the go-ahead to commit and push, and the demo video.
