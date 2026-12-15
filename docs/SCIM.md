# SCIM provisioning

With SCIM 2.0 your identity provider (IdP: Okta, Microsoft Entra ID, Authentik, or any other SCIM client) keeps the Kanbun user list in step: someone who joins gets an account, a changed name or role follows, and someone who leaves is signed out and deactivated, without an admin doing it by hand. It works next to [single sign-on](SSO.md): SCIM decides who has an account, SSO is how they sign in.

This version provisions **users**, guests included. Groups and board membership are not provisioned yet: turn group sync off in the IdP, or ignore its errors for `/Groups`.

## Turn it on

Set a token of at least 32 characters and restart Kanbun:

```
SCIM_TOKEN="<openssl rand -hex 32>"
```

| Variable | Meaning |
| --- | --- |
| `SCIM_TOKEN` | The bearer token the IdP sends. SCIM is off, and `/api/scim` answers `404`, until it is set to 32 characters or more. |
| `SCIM_MATCH_EMAIL` | `true` also finds existing accounts by the email address in their Settings (see [Accounts you already have](#accounts-you-already-have)). Default `false`. |
| `SCIM_TRUST_EMAIL` | `true` also links the first SSO login by email when the IdP does not say whether the address is verified. Needed for Microsoft Entra ID (see [Signing in](#signing-in)). Default `false`. |

Enter in the IdP:

- **Base URL** (Entra: Tenant URL): `<NEXTAUTH_URL>/api/scim/v2`, for example `https://kanbun.example.com/api/scim/v2`
- **Authentication**: bearer token, the value of `SCIM_TOKEN`

The token can create admins and lock people out, so treat it like an admin password. To replace it, change the variable, restart, and enter the new one in the IdP.

## What is provisioned

| SCIM attribute | In Kanbun |
| --- | --- |
| `userName` | How the IdP finds the user again; unique, ignoring case. The Kanbun username is made from it once (`ada@example.com` becomes `ada`, or `ada-2` when taken) and stays the same after a rename, so mentions and links keep working. |
| `externalId` | Stored, and used to link the first SSO login. |
| `displayName`, else `name` | The shown name, up to 64 characters. |
| `emails` | The address for notification emails: the primary one, else the `work` one, else the first. |
| `active` | `false` deactivates the account: it is signed out everywhere, its API tokens stop working, and it disappears from pickers. `true` brings it back. |
| `roles` | The [instance role](ROLES.md): `admin`, `member` or `guest`. With several, the highest counts. |
| `userType` | `Guest` or `Member`, used when `roles` has no role Kanbun knows. Never makes an admin. |

Everything else is ignored, passwords included: a provisioned account has no password and signs in with SSO.

- A new user without a role is a member. When the IdP does not send a role, Kanbun keeps the one the user has, so you can also manage roles in Kanbun.
- A user who becomes a guest stops being owner of their boards and stays on them as a member, as when an admin does it.
- The last active admin can not be deactivated, deleted or demoted; the request gets `403`.
- People can still change their name and notification address in Settings. The IdP's value replaces them when it changes there, not on every sync.
- With `OIDC_ADMIN_GROUP`, the group decides about the admin role at each SSO login. Use that or `roles`, not both.

**Deleting** a user in the IdP (or taking them out of the app's scope in Authentik) deactivates the account and hides it from SCIM. Their cards, comments and history stay, and creating the same `userName` again brings the same account back. To erase an account, delete it in **Admin, Users**. When an admin reactivates a deleted account by hand, SCIM treats it as an ordinary Kanbun account again.

### Accounts you already have

The IdP looks every user up by `userName` before creating one. Kanbun answers with an existing account, which the IdP then takes over, in this order:

1. The account with that **Kanbun username**.
2. For an email address: the one account **linked to it through single sign-on**.
3. With `SCIM_MATCH_EMAIL=true`: the one account with that address in **Settings**. Off by default because people type that address themselves: someone who entered a colleague's address would be taken for them. Turn it on only if you trust every user not to.

If none matches, a new account is created. So before the first sync, check in **Admin, Users** that the usernames match what your IdP sends, or that people have linked their SSO account. Accounts the IdP does not know, such as a break-glass admin, are left alone.

A taken over account keeps its password, boards and history. The users page shows a **SCIM** badge on accounts the IdP manages, and the `userName` it uses.

## Signing in

At the first SSO login Kanbun links the IdP account to the provisioned user, without `OIDC_ALLOW_SIGNUP` or `OIDC_MATCH_EMAIL`, by the first of these that matches:

1. The IdP's subject (`sub`) equals the `externalId`. This is the case with Okta and with Authentik's defaults.
2. The **verified** email (`email_verified: true`) equals the SCIM email or `userName`.
3. With `SCIM_TRUST_EMAIL=true`, the same for an email the IdP says nothing about. An address marked as unverified is never used.
4. With `OIDC_MATCH_USERNAME=true`, `preferred_username` equals the `userName`.

Only values the IdP sent over SCIM count, never an address typed into Settings. Keep `OIDC_ALLOW_SIGNUP` off if SCIM alone should decide who has an account.

## Okta

1. Applications, your Kanbun app, General, App Settings: turn on **SCIM** provisioning. The app then has a **Provisioning** tab.
2. Provisioning, Integration: SCIM connector base URL as above, unique identifier field `userName`. Supported actions: **Push New Users** and **Push Profile Updates** (leave Push Groups off). Authentication mode **HTTP Header**, with the token. Test the configuration.
3. Provisioning, To App: turn on **Create Users**, **Update User Attributes** and **Deactivate Users**.
4. Assign people or groups to the app.

For guests, map `userType` to `Guest` for the people who should be one.

## Microsoft Entra ID

1. Enterprise applications, New application, **Create your own application** (non-gallery).
2. Provisioning, mode **Automatic**: Tenant URL and Secret Token as above, then Test Connection.
3. Mappings: turn off **Provision Microsoft Entra ID Groups**. In the user mapping keep `userName`, `active`, `displayName`, `emails[type eq "work"].value`, `name.givenName`, `name.familyName` and `externalId`. For guests, add a mapping from `userType` to `userType`: Entra's own values are `Member` and `Guest`.
4. Assign people to the application and start provisioning. Entra syncs about every 40 minutes.

Entra does not say whether an email address is verified, so set `SCIM_TRUST_EMAIL=true` for people to be linked at their first SSO login. Only do that with the issuer of your own tenant (`https://login.microsoftonline.com/<tenant id>/v2.0`), where your admins control the addresses, and make sure that the `mail` of each user is what SCIM sends.

## Authentik

1. Applications, Providers, Create, **SCIM Provider**. URL and token as above. Keep the default user property mapping and remove the group property mapping.
2. Open the Kanbun application and add the provider under **Backchannel Providers**, so it shares the application's access policies with the OpenID Connect provider.
3. Authentik also syncs groups. Until Kanbun supports them, those requests get `404`; users are synced all the same.

Authentik sends neither a role nor a user type. For guests, add a SCIM property mapping such as:

```python
if ak_is_group_member(request.user, name="kanbun-guests"):
    return {"userType": "Guest"}
return {"userType": "Member"}
```

## Other clients

The endpoint follows RFC 7643 and RFC 7644, with JSON as `application/scim+json` or `application/json`:

| Request | |
| --- | --- |
| `GET /Users?filter=&startIndex=&count=` | Everyone except deleted users, up to 200 per page. Filters: `eq`, joined with `and`, on `userName`, `externalId`, `id`, `emails.value`, `displayName` and `active`. Others answer `400 invalidFilter`. |
| `POST /Users` | `201`, or `409 uniqueness` when the `userName` already stands for an account. |
| `GET`, `PUT`, `PATCH`, `DELETE /Users/{id}` | `PUT` and `PATCH` answer with the user; `DELETE` with `204`. |
| `GET /ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` | What is supported. Bulk, sorting, ETags and password changes are not. |

30 wrong tokens a minute from one address are answered with `401`, then with `429`. The right token has no rate limit.

## Audit log

What the IdP does is recorded without an actor and with `via: scim` in the details: `user.create`, `user.role` (and `board.memberRole` for boards a new guest owned), `user.deactivate` (also for a delete) and `user.activate`. `scim.link` records an existing account being taken over, with the `userName`.
