# Codex Console for Paseo

[简体中文](OVERVIEW.zh-CN.md) · [User guide](OVERVIEW.md) · [Data access](OVERVIEW.md#data-access)

See how much Codex quota you have left, when it resets and which sessions used the most tokens. You can keep using your Codex++ or Magpie gateway.

![Weekly token estimates for one account in Usage](assets/market/usage.png)

## Get started

Use Paseo 0.22.4 or later with the Codex provider. On the machine running the Paseo daemon, sign in through Codex, Codex++ or Magpie and run:

```sh
paseo plugin install npm:codex-console-paseo
```

Open **Codex Console** from the Command Center. To refresh live quotas, set up a manual HTTPS proxy in the host’s macOS network settings. You can review local usage without a proxy.

On a phone, connect to the host running the plugin and tap **Codex Console** at the top of the sidebar. You can also enter `/codex-console` in a session.

## Check an account

- In **Accounts**, choose **Show in sidebar** to see an account’s remaining quota without switching sessions. The periods shown depend on the account’s plan and seat.
- Choose **View usage** to see the weekly estimate in tokens or USD. Select a point on the trend to see how much was left at that time.
- In **Usage**, filter by time, model or provider and open a session to see its requests. If you change plans, your usage stays together and weekly estimates use only samples from the same plan. Set rates in **Model pricing** to estimate costs. Dollar amounts are estimates, not charges.

![Subscription limits and reset times in Accounts](assets/market/accounts.png)

## Compare model fingerprints

Open **Model fingerprint** to compare models from Codex++, Magpie or a Codex subscription. Each selected model receives three prompts. Retry failed samples individually or together without repeating successful calls. To compare replies you already have, choose **Manual**.

Use **Check for updates** to refresh the [Dubias](https://github.com/Ikaleio/dubias) reference library. Results measure similarity to the models in that library and cannot establish model identity.

## Track resets

Open **Reset tracker** for announcements, a reset calendar and Codex service status. Choose **Enable alerts** to receive notifications about global resets, banked resets and unused quota before an announced reset. Refresh your account to check whether its limits have changed.

![Reset tracker with sample announcements and account limits](assets/market/resets.png)

The tracker reads public updates from [codex-resets.com](https://codex-resets.com/) and [codex-reset.com](https://codex-reset.com/) through the system HTTPS proxy. Neither site receives your sign-in details or usage.

## Compare models

Turn on **Settings → Shortcuts and indicators → Model radar**. Open **Model radar** to compare benchmark scores, task costs, response speeds and community ratings from [Codex Radar](https://codexradar.com/). Choose a model and effort level as a baseline to see how another compares. Community quota estimates are separate from your own usage.

![Comparing model scores and costs in Model radar](assets/market/radar.png)

## Development

Use Node.js 24 or later. Paseo provides the runtime libraries.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run check:package
```

On a development host, run `paseo plugin install .` from the checkout. After editing, run `paseo plugin reload codex-console` and check the status with `paseo plugin ls codex-console`.

The console’s design draws on [Paseo Antigravity Console](https://github.com/Kel077/paseo-antigravity-console).

[Apache-2.0](LICENSE)
