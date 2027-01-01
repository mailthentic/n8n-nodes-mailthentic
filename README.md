# @mailthentic/n8n-nodes-email-verifier

Verify email addresses in your [n8n](https://n8n.io/) workflows with [Mailthentic](https://mailthentic.com/). Check a new lead before it reaches your CRM, clean a list before you send to it, or start a workflow when a list is finished.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Example workflows](#example-workflows) · [Results](#results) · [Limits](#limits) · [Resources](#resources)

## Installation

n8n has verified this node, so you can install it on n8n Cloud and on self-hosted n8n:

1. Open a workflow and select **+** to open the nodes panel.
2. Search for **Mailthentic** and choose it under **More from the community**.
3. Select **Install**. Only an instance owner or admin can do this.

See n8n's [guide to verified community nodes](https://docs.n8n.io/integrations/community-nodes/installation/verified-install/) if the node does not appear. The package name is `@mailthentic/n8n-nodes-email-verifier`.

## Credentials

1. [Create a Mailthentic account](https://mailthentic.com/) and confirm your email address.
2. Create an API key in your dashboard with the `verify:read` and `verify:write` scopes.
3. In n8n, add a **Mailthentic API** credential and paste the key.

n8n tests the key when you save it. The test uses no credits.

## Operations

### Mailthentic

| Resource | Operation | What it does | Credits |
| --- | --- | --- | --- |
| Email | Verify | Checks one address and waits for the result | 1 |
| List | Verify | Submits typed addresses or a CSV, XLSX or TXT file | 1 per unique address |
| List | Get | Returns the progress and totals of a list | 0 |
| List | Get Results | Returns one item per address in a finished list | 0 |
| Account | Get | Returns the account name and remaining credits | 0 |

Verify Email works on any account with credits. Verify List needs a monthly or yearly plan. The node can also be used as a tool by an AI Agent.

### Mailthentic Trigger

Starts a workflow when a list finishes or when a verification fails, including a single check. It needs a monthly or yearly plan, and your n8n instance must be reachable from the internet over HTTPS on port 443 (or HTTP on port 80).

## Example workflows

**Check a form lead before it reaches your CRM**

1. **n8n Form Trigger** with an Email field.
2. **Mailthentic**: Email > Verify, with Email set to `{{ $json.Email }}`.
3. **Switch** on `{{ $json.bucket }}`: send `valid` to your CRM, stop `invalid`, and send everything else to a review step.

**Clean a list and use the results**

1. Workflow A: read a file, then **Mailthentic**: List > Verify with Source set to File.
2. Workflow B: **Mailthentic Trigger** on List Finished, then **Mailthentic**: List > Get Results with Job ID set to `{{ $json.data.uuid }}` and **Return All** turned on.

To verify addresses from many items as one list, put an **Aggregate** node before List > Verify and use an expression that returns the array.

## Results

| Field | Meaning |
| --- | --- |
| `status` | The detailed status, such as `deliverable_confirmed`, `risky_catch_all` or `invalid` |
| `bucket` | The group the status belongs to: `valid`, `risky`, `invalid` or `unknown` |
| `recommendation` | What to do with the address, in plain words |
| `confidence_score` | How strong the evidence is |
| `reason` | Why the address got this status |

Turn off **Simplify** to get every field. If a check takes longer than the **Timeout** option, the node returns the status `pending` with a `job_id`, which you can look up later with List > Get.

A catch-all domain accepts every address, so Mailthentic reports it as risky. Verification never sends an email to the address.

## Limits

When Mailthentic asks the node to slow down, it waits and tries again. An account can run only a few lists at the same time, so submit one list per run, or turn on **Continue On Fail** to keep the job IDs of the lists that were accepted. Free accounts can run a limited number of checks at once and get a limited number of mailbox checks; see [pricing](https://mailthentic.com/pricing/).

## Resources

- [Email verification API](https://mailthentic.com/email-verification-api/)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Support: support@mailthentic.com

## License

[MIT](LICENSE.md)
