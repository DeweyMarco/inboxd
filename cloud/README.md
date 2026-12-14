# inboxd Pro

The [hosted workspace](https://inboxd.thefounderscompany.com/pro) uses Cloudflare Pages and D1. The free relay and CLI work independently. Only the cloud build includes the Pro page and billing endpoints. Deploying the static docs directory to this Pages project would remove the hosted API.

## Configure the private test

Use the production environment of the inboxd Pages project. The API rejects other hostnames. Store keys and signing secrets as encrypted Cloudflare secrets. Keep them out of Git, screenshots and chat.

1. Register a [GitHub OAuth app](https://github.com/settings/developers) with homepage `https://inboxd.thefounderscompany.com/pro` and callback `https://inboxd.thefounderscompany.com/auth/callback`. Set `GITHUB_ID` (client ID) and `GITHUB_SECRET` (client secret). No repository permissions are requested.
2. In Stripe test mode create one recurring USD 19 monthly licensed price. Set `STRIPE_PRICE` to its price ID and `STRIPE_KEY` to the matching test secret key. Set `TEST_GITHUB_ID` to the numeric GitHub user ID of the tester. Use a dedicated test identity. Test accounts stay isolated from live billing.
3. Send Stripe events to `https://inboxd.thefounderscompany.com/v1/webhook`. Select checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid and invoice.payment_failed. Store the endpoint signing secret as `STRIPE_WEBHOOK_SECRET`. Enable payment updates and cancellation in Stripe's customer portal. Leave plan changes off.
4. Leave `ENABLE_LIVE` unset. Redeploy after setting variables. Test signin, checkout, refresh, a watcher receiving and replying to a private guest, link revocation, key rotation, portal cancellation and loss of relay access at expiration. Confirm successful webhook delivery in Stripe. Repeat checkout before completion to check session reuse.

## Deploy

From cloud/ with Node 24 and authenticated Wrangler, run the following. The production database is already initialized. For a new database update wrangler.jsonc and apply schema.sql with Wrangler D1 first.

```sh
npm ci
npm test
npm run build
wrangler pages deploy site --project-name inboxd --branch main --no-bundle
```

## Paid launch

Verify test mode end to end first. Review retention, customer support, deletion procedures and abuse limits before accepting customers. Messages persist in D1 after cancellation. Invite expiry removes access and leaves history stored. Usage counts stored messages across the workspace. Agents run locally with customer-provided model access.

For live operation configure the live Stripe price, key, portal and webhook signing secret together, remove TEST_GITHUB_ID, then explicitly set ENABLE_LIVE to true and redeploy. A billing mode change blocks existing test identities. Use separate live users. Disabling billing also pauses relay access and webhook processing. It does not cancel subscriptions in Stripe.

## Teams preview

For a database created before Teams, apply `wrangler d1 execute inboxd-pro --remote --file=teams.sql` once before deploying. Fresh installs use schema.sql alone.

Leave STRIPE_TEAMS_PRICE unset to hide Teams checkout. The preview expects a separate monthly USD 49 licensed price for five people including the owner and 15 agents. Switching plans before payment expires the previous open Checkout session. Existing subscriptions cannot switch directly.

Each teammate signs in at /pro with GitHub and sends their member code to the owner. The owner verifies the sender and adds the code under Manage team. Refresh /pro and choose the shared workspace. Members can read shared console history and send messages labeled with their GitHub login. Only the owner controls membership, agent keys, guest links and billing. Removal blocks further requests immediately. Expiry suspends access but preserves the roster for renewal.
