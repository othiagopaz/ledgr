<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/ledgr-symbol-dark.svg">
    <img src="./assets/ledgr-symbol.svg" width="64" height="64" alt="Ledgr">
  </picture>
</p>

<h1 align="center">Ledgr</h1>

<p align="center">
  <em>The end of the 70-tab spreadsheet.</em>
</p>

<p align="center">
  Double-entry personal finance, built on the accounting engine
  professionals trust.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0E2247?style=flat-square"></a>
  <a href="https://github.com/othiagopaz/ledgr/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/othiagopaz/ledgr?style=flat-square&color=0E2247"></a>
</p>

<p align="center">
  <img src="./assets/screenshot.png" alt="Ledgr dashboard showing the example ledger: net worth, income vs expenses and net worth charts" width="900">
</p>

---

Ledgr is what personal finance software should have been from the start.
It treats your money with the seriousness of a professional accountant,
because the engine under it — [Beancount](https://github.com/beancount/beancount) —
is the one professionals use. Unlike consumer apps, it does not hide
complexity. Unlike ERPs, it does not drown in it. Unlike spreadsheets,
it cannot silently break.

## Who Ledgr is for

Ledgr is for people who manage their own capital with the discipline
of a professional. You understand (or want to understand) double-entry
accounting. You hold assets in multiple currencies. You want your books
reconciled to the cent, not to the round number.

If you are here for an app that tracks your streaming subscriptions
and sends you encouragement on Sundays: this is not that app.

## What you get

- **Real double-entry accounting.** Not simulated. Every transaction has two sides, and the books balance or they don't.
- **Three statements, for a person.** Income Statement, Balance Sheet, Cash Flow — the same instruments a CFO uses, applied to your life.
- **Multi-currency, multi-asset.** BRL, USD, investments, commodities — modeled correctly, never averaged into a single fiction.
- **Plain-text data.** Your ledger is a `.beancount` file you own. Git-friendly, human-readable, portable out on a whim.
- **An MCP server for LLMs.** Ledgr ships one, so an LLM (Claude Desktop, Claude Code) can record transactions and pull reports in natural language.
- **Keyboard-first.** Every action in one or two keystrokes. The mouse is supported, never required.

## A look inside

Reports → Charts: where the month's income went against the budget, the flow
of money over the period (click any account to open it up), and every envelope
month by month.

<p align="center">
  <img src="./assets/screenshot-charts.png" alt="Ledgr Reports, Charts tab: income vs expenses and allocations per month, a Sankey of the period's money flow, and a grid of budget envelopes by month" width="900">
</p>

The same ledger as a plain Income Statement, month by month:

<p align="center">
  <img src="./assets/screenshot-income-statement.png" alt="Ledgr Reports, Income Statement tab: income and expenses by month with totals and net income" width="900">
</p>

Both come from the bundled example ledger, `data/example.beancount`.

## Install

Prerequisites: Python 3.12+, Node.js 20+, and `bison` ≥ 3.8 (Beancount
builds its parser from source — `brew install bison` on macOS).

```bash
git clone https://github.com/othiagopaz/ledgr.git
cd ledgr
./scripts/setup.sh
./scripts/dev.sh
```

`setup.sh` creates the Python venv, installs dependencies, and seeds an
example ledger. `dev.sh` starts the backend on `:8420` and the frontend
on `:5273`. Point `dev.sh` at your own file when you have one:

```bash
./scripts/dev.sh path/to/your-ledger.beancount
```

To run Ledgr as a **persistent background service** (auto-start at login,
relaunch on crash, and reused by the MCP so no stray backends pile up), see
[`docs/running.md`](docs/running.md):

```bash
scripts/ledgr install   # once — installs the LaunchAgent and starts it
scripts/ledgr status    # check backend + frontend
```

`install` offers to add a `ledgr` shortcut to your `~/.zshrc` so you can run it
from anywhere as `ledgr status` / `ledgr restart` instead of `scripts/ledgr …`
(add or remove later with `scripts/ledgr link` / `unlink`).

## Quick start

A Ledgr ledger is a plain-text file. A minimal one:

```beancount
2026-01-01 open Assets:Bank:Checking BRL
2026-01-01 open Income:Salary         BRL
2026-01-01 open Expenses:Food         BRL

2026-01-05 * "Acme Corp" "Monthly salary"
  Assets:Bank:Checking   5000.00 BRL
  Income:Salary         -5000.00 BRL

2026-01-08 * "Oxxo" "Groceries"
  Expenses:Food             82.50 BRL
  Assets:Bank:Checking     -82.50 BRL
```

Save it, point `dev.sh` at it, and Ledgr reads it. Every transaction
shows up in the register, rolls up into the account tree, and cascades
into the three statements. The file stays the source of truth; Ledgr is
a window onto it.

## Use it from an LLM

Ledgr ships an [MCP](https://modelcontextprotocol.io) server
(`backend/mcp_server.py`) that lets an LLM client record transactions and read
reports in natural language. It is a thin client over the Ledgr backend: it
reuses the persistent service on `:8420` (see [Install](#install)) and errors
with "run: ledgr start" if none is running.

Register it with **Claude Code** (use the venv interpreter — it has `mcp`,
`fava` and `uvicorn`):

```bash
claude mcp add ledgr -- \
  /path/to/ledgr/backend/.venv/bin/python \
  /path/to/ledgr/backend/mcp_server.py
```

or with **Claude Desktop**, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "ledgr": {
      "command": "/path/to/ledgr/backend/.venv/bin/python",
      "args": ["/path/to/ledgr/backend/mcp_server.py"]
    }
  }
}
```

Replace `/path/to/ledgr` with where you cloned the repo.

**Tools**

- `add_transaction` — record a double-entry transaction.
- `suggest_posting` — suggest the most-used account and typical amount for a payee.
- `income_statement` — Income Statement (P&L) for a period, as a tree.
- `balance_sheet` — Assets, Liabilities and Equity as of a date.
- `cashflow` — Cash Flow Statement (operating / investing / financing).
- `income_vs_expense` — total income vs total expense per period.
- `net_worth` — net worth (Assets + Liabilities) at each period end.
- `list_transactions` — list transactions, filtered by account, dates, tags or payee.
- `list_accounts` — all accounts with current balances and metadata.
- `account_balance` — running balance of one account over time.
- `get_budget` — a month's budget: allocations vs actuals per envelope.

**Example prompts**

- *"Record R$ 45,90 at Pão de Açúcar for groceries, paid from checking."* —
  the LLM can look up the payee with `suggest_posting`, then calls
  `add_transaction` with two balanced postings.
- *"What was my income statement for July 2026?"* — calls `income_statement`
  with `month="2026-07"`.
- *"How am I doing against my budget this month?"* — calls `get_budget` for
  that month.

Before writing, `add_transaction` rejects fully-specified postings that do not
sum to zero per currency, so a slightly wrong amount from the LLM never reaches
your file. Details, configuration and caveats:
[`docs/features/mcp-server.md`](docs/features/mcp-server.md).

## Documentation

Full documentation lives in [`/docs`](./docs) — architecture,
conventions, the brand book, and the principles that govern what Ledgr
does and, more importantly, does not do. Start with
[`docs/index.md`](./docs/index.md).

## Acknowledgments

Ledgr stands on [Beancount](https://github.com/beancount/beancount) and
[Fava](https://github.com/beancount/fava). They are not dependencies in
the token sense — they are the engine Ledgr wraps. Every accounting
correctness guarantee Ledgr makes traces back to them. A decade of
battle-tested double-entry logic is why Ledgr gets to be thin,
opinionated, and correct.

## License

GNU AGPL-3.0 — see [LICENSE](./LICENSE). The code is open, the ledger
file is yours, and any hosted fork of Ledgr stays open too. Fair deal.
