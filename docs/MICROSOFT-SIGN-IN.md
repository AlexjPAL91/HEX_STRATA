# Sign in with Microsoft

People sign in to Strata with their work Microsoft account. Strata uses OpenID Connect with the authorization code flow and PKCE, checks Microsoft's signature on every sign-in, and only accepts accounts from your tenant.

## 1. Register Strata in Entra ID (about 10 minutes, needs an Entra admin)

1. Azure portal → **Microsoft Entra ID** → **App registrations** → **New registration**.
2. Name: `Strata`. Supported account types: **Accounts in this organizational directory only**.
3. Redirect URI: platform **Web**, address `https://<your Strata address>/api/auth/microsoft/callback` (for Render, `https://axis-xxxx.onrender.com/api/auth/microsoft/callback`).
4. After it's created, copy the **Application (client) ID** and **Directory (tenant) ID**.
5. **Certificates & secrets** → **New client secret** → copy its **Value** (shown once). Note the expiry date and renew it before then.
6. **Token configuration** → **Add optional claim** → ID token → `email`. If you want groups to control access: **Add groups claim** → **Security groups** → ID token: **Group ID**.
7. **API permissions**: the default `User.Read` (delegated) is enough. Grant admin consent so people aren't asked.

## 2. Tell Strata

Set these in Render's **Environment** tab (or `.env`), then redeploy:

| Setting | Value |
| --- | --- |
| `MS_TENANT_ID` | Directory (tenant) ID |
| `MS_CLIENT_ID` | Application (client) ID |
| `MS_CLIENT_SECRET` | The secret's value |
| `MS_ALLOWED_DOMAINS` | Your email domains, for example `pal.com,tenneco.com` |
| `MS_AUTO_CREATE` | `true` to create accounts on first sign-in; `false` to only let invited people in |
| `MS_GROUP_MAP` | Optional; see below |
| `PASSWORD_SIGN_IN` | Leave `true` while you test. Then `false`: only admins keep passwords, for emergencies |

The sign-in page then shows **Sign in with Microsoft**. Existing Strata accounts are linked the first time someone signs in, by email address.

## 3. Let Entra groups decide access (optional)

`MS_GROUP_MAP` maps an Entra group's object id to Strata access:

```json
{ "4a1f…": "admin", "7c2e…": "treasury:approver", "9b3d…": "treasury:member", "1e6a…": "cadence:pm" }
```

At every sign-in:
- People in an `admin` group become Strata admins; people not in it lose admin rights.
- For each area named in the map, people get the highest role their groups give them, and lose that area if they're in none of its groups.
- Areas not named in the map are still managed in Admin › Provisioning.

### Groups that follow Entra (for Document Vault access)

In **Admin › Microsoft sign-in**, paste an Entra security group’s Object ID next to an Strata group. At each Microsoft sign-in, Strata adds the person to, or removes them from, every linked group to match Entra. Document Vault roles granted to that Strata group (in **Document Vault › Categories & access**) then follow Entra. If the token has no groups claim at all, linked groups are left as they are.

If someone is in more than 200 groups, Microsoft leaves groups out of the token; give them access in Provisioning instead, or use a group filter in the app registration.
