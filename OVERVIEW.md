# Codex Console

Check your remaining Codex quota in the Paseo sidebar. Open **Usage** to compare accounts, see how much you can still use this week and review costs by session. You can track usage with your existing Codex++ or Magpie gateway.

## Get started

Use Paseo 0.22.4 or later with the Codex provider. Sign in through Codex, Codex++ or Magpie on the machine running the Paseo daemon. Open **Codex Console** from the Command Center.

On a phone, connect to the same host and tap **Codex Console** at the top of the sidebar. You can also enter `/codex-console` in a session, even when the sidebar quota display is hidden.

In **Accounts**, filter by sign-in source and choose **Show in sidebar** to see an account’s remaining quota. Pro and Business Premium show the weekly limit only. Plus and Business Standard have both five-hour and weekly limits. Pinning an account does not switch your sessions. If a subscription is missing, check that the app saved your ChatGPT sign-in to a local file. An API key or a sign-in stored only in Keychain does not provide subscription limits.

Use **Accounts → Manage visibility** to hide or restore accounts. Accounts excluded from the Codex++ pool are hidden by default unless another source is active. Choose **Follow source** to restore automatic visibility. Totals, charts and session bills exclude hidden accounts. Show an account again to see its past usage and costs. Rotation is unchanged.

You can view local usage without a proxy. Live quota checks and choosing a subscription for a session require a manual HTTPS proxy in the host’s macOS network settings. If the proxy is unavailable, those requests stop. Quota refresh is manual by default. In **Settings**, you can refresh the sidebar account or all subscriptions every 15 minutes.

## Review weekly usage

Select **View usage** on an account to open **Usage → Current quota week**. Switch between tokens and USD to see the estimated total and remaining capacity until that account’s next reset. Select a point on the trend to see the estimate at that time.

- **Other devices:** Using the same subscription on multiple devices can affect the estimate. In **Sampling and device usage**, you can import usage from another device for this week’s estimate. The local usage report stays separate.
- **Custom dates:** Choose **Custom** in **Usage** to select a start and end time within the last 365 days, down to the minute in your device’s time zone.
- **Plan changes:** Usage stays together by account. Weekly capacity and cost estimates use samples from the same plan.
- **Session costs:** Filter by model or provider and compare main sessions with subagents. Set rates per million tokens in **Model pricing**. USD amounts are estimates, not charges or a subscription balance.
- **In a session:** Use `/codex-usage` to review usage and `/codex-tasks` to see tasks and pending questions.

## Inspect a session

Use `/codex-context` to see the account and limits for the selected model, the estimated context breakdown, remaining space, and turns and calls since the last compaction. Pinning an account in the sidebar does not change this view. If the gateway has not identified an account, the session omits its quota.

Select the speed indicator to see generation speed and cache hits for the last 20 calls on the selected route. When space is limited, use the composer’s overflow menu. To save model presets from a session, enable the shortcut under **Settings → Shortcuts and indicators**.

Open **Subagents** to find child sessions from the past 30 days by model or parent session and review individual bills.

## Compare model fingerprints

In **Model fingerprint**, select models from Codex++, Magpie or a Codex subscription. Each target receives the same three prompts and uses its own quota. Selecting a subscription sends the test to the official service. Choose **Manual** to paste replies without making model requests.

One or two usable replies give a ranking. With all three, you can also see confidence within the library. The top match is not proof of model identity. Retry individual failures or all unfinished samples in the same batch, including from history.

The host keeps the last 20 batches, including prompts, numeric samples and rankings. You can clear them in **History**. Choose **Check for updates** to get the latest reference library from [Dubias](https://github.com/Ikaleio/dubias). The update sends no account details or replies to GitHub.

## Track resets

Open **Reset tracker** to check announcements, select a day on the calendar or review Codex service incidents. The 24-hour and 48-hour forecasts are estimates. Upcoming resets appear in chronological order. The pace marker on each quota bar follows the next reset if it comes before the account’s usual reset. Refresh quota to check whether a reset has reached your account.

Choose **Enable alerts** for reset announcements, global resets and banked resets. If you still have quota shortly before a scheduled reset, a recent quota reading can also trigger a reminder. Alerts are off by default.

## Compare models

**Model radar** is off by default. Turn it on under **Settings → Shortcuts and indicators** on the host you want to use. Choose a model and effort level, select **Set as baseline**, then open a second result to compare scores, cost and time. You can also compare generation speeds, community ratings and quota estimates. Community estimates do not change your personal weekly estimate.

## Choose a subscription for a session

Subscription selection and automatic rotation are off by default. To use a specific account, enable **Choose subscriptions by session** in **Settings** and use `/account` in that session. The session will bypass your gateway and use the selected subscription’s quota. To return to your gateway, wait for the turn to finish and choose **Sessions → Reopen with Codex settings**.

## Data access

The plugin reads sign-in files, gateway settings and logs, Codex session history, Paseo timelines and workspace files for previews. It stores preferences, quota history and usage on the Paseo host. Connected clients can display account names, usage, reports and file previews. Device exports include subscription and request identifiers, plan, reset time, timestamps, model names and token counts.

Quota checks send your access token and workspace ID to ChatGPT. Sessions using a selected subscription send prompts, attachments and tool results to OpenAI through the system proxy. Other sessions use the provider configured in Codex.

The host checks [codex-resets.com](https://codex-resets.com/) and [codex-reset.com](https://codex-reset.com/) every 15 minutes through the macOS system HTTPS proxy, even with alerts off. When a reset is scheduled, automatic checks pause until the announced time. You can still refresh manually. Neither site receives your account details, prompts or usage.

When you open **Model radar**, the host reads public results from [Codex Radar](https://codexradar.com/) and speed-api.codexradar.com through the same proxy. Your search terms, sign-in details and usage stay on your devices.
