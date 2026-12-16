# SCIM provisioning

With SCIM 2.0 your identity provider (IdP: Okta, Microsoft Entra ID, Authentik, or any other SCIM client) keeps the Kanbun user list in step: someone who joins gets an account, a changed name or role follows, and someone who leaves is signed out and deactivated, without an admin doing it by hand. It works next to [single sign-on](SSO.md): SCIM decides who has an account, SSO is how they sign in.

It provisions **users**, guests included, and **groups**. An admin links a group to boards, and its members are then added to and removed from those boards as they join and leave the group. Group sync is optional: users work without it.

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

The token can create admins, give people access to boards and lock people out, so treat it like an admin password. To replace it, change the variable, restart, and enter the new one in the IdP.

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

## Groups and boards

Groups the IdP sends appear in **Admin, Groups** with their members. A group does nothing until an admin links it to a board there and picks a board role: **Owner**, **Member** or **Observer** ([roles](ROLES.md)). Then:

- everyone in the group is on the board with that role, and people who join the group later are added;
- people who leave the group, and everyone when the group is deleted or unlinked, are removed from the board;
- with several groups on one board, a person gets the highest role of their groups and stays while one of them remains;
- a **guest** in a group with the Owner role is a member of the board;
- people who were **added by hand** keep their place and their role, whatever their groups say. To let the group decide about someone, remove them from the board in board settings; they are added through the group at its next change, or at once when an admin clicks **Change** next to the board in **Admin, Groups**.

Board settings show who is on the board through which group. Board owners can not change or remove those people; admins do it by changing the group or its link. Admins see every board anyway, so a group does not restrict them.

Group names are unique, ignoring case. Nested groups are not supported: send a flat member list. Deleting a user over SCIM takes them out of all their groups. A board in the trash keeps its links and comes back with whoever is in its groups by then. Turning SCIM off changes nobody's boards; the groups stay in **Admin, Groups**, where you can unlink them.

Groups do not set the instance role. Use `roles` or `userType` for that.

## Accounts you already have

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
2. Provisioning, Integration: SCIM connector base URL as above, unique identifier field `userName`. Supported actions: **Push New Users**, **Push Profile Updates** and, for groups, **Push Groups**. Authentication mode **HTTP Header**, with the token. Test the configuration.
3. Provisioning, To App: turn on **Create Users**, **Update User Attributes** and **Deactivate Users**.
4. Assign people or groups to the app.
5. For boards by group: tab **Push Groups**, push the groups you want, then link them in Kanbun. Their members must also be assigned to the app; Okta recommends not to use the same group for assignment and for push.

For guests, map `userType` to `Guest` for the people who should be one.

## Microsoft Entra ID

1. Enterprise applications, New application, **Create your own application** (non-gallery).
2. Provisioning, mode **Automatic**: Tenant URL and Secret Token as above, then Test Connection.
3. Mappings: turn **Provision Microsoft Entra ID Groups** on (`displayName`, `externalId`, `members`) or off if you do not need groups. In the user mapping keep `userName`, `active`, `displayName`, `emails[type eq "work"].value`, `name.givenName`, `name.familyName` and `externalId`. For guests, add a mapping from `userType` to `userType`: Entra's own values are `Member` and `Guest`.
4. Assign people, or the groups to send, to the application and start provisioning. Only direct members of a group are sent. Entra syncs about every 40 minutes.

Entra does not say whether an email address is verified, so set `SCIM_TRUST_EMAIL=true` for people to be linked at their first SSO login. Only do that with the issuer of your own tenant (`https://login.microsoftonline.com/<tenant id>/v2.0`), where your admins control the addresses, and make sure that the `mail` of each user is what SCIM sends.

## Authentik

1. Applications, Providers, Create, **SCIM Provider**. URL and token as above. Keep the default user and group property mappings.
2. Open the Kanbun application and add the provider under **Backchannel Providers**, so it shares the application's access policies with the OpenID Connect provider.
3. Authentik sends every group by default. Use the provider's group filter to send only the ones you want to link to boards.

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
| `GET /Groups?filter=&startIndex=&count=` | Filters: `eq`, joined with `and`, on `displayName`, `externalId`, `id` and `members.value`. `excludedAttributes=members` leaves the member lists out. |
| `POST /Groups` | `201`, or `409 uniqueness` when a group has that `displayName`. `members` are the ids of users; unknown ones are left out, as the answer shows. |
| `GET`, `PUT`, `PATCH`, `DELETE /Groups/{id}` | `PUT` answers with the group, and changes the members only when it has `members`. `PATCH` and `DELETE` answer with `204`. Bodies up to 4 MB, any number of operations. |
| `GET /ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` | What is supported. Bulk, sorting, ETags and password changes are not. |

30 wrong tokens a minute from one address are answered with `401`, then with `429`. The right token has no rate limit.

## Audit log

What the IdP does is recorded without an actor and with `via: scim` in the details: `user.create`, `user.role` (and `board.memberRole` for boards a new guest owned), `user.deactivate` (also for a delete) and `user.activate`. `scim.link` records an existing account being taken over, with the `userName`.

For groups: `scimGroup.create`, `scimGroup.rename`, `scimGroup.members` (how many came and went, and up to 20 names each) and `scimGroup.delete`. What an admin does in **Admin, Groups** is `scimGroup.boardAdd`, `scimGroup.boardRole` and `scimGroup.boardRemove`, with the admin as the actor. Each person who is added to a board, changed or removed as a result is also a `board.memberAdd` (or `board.guestInvite`), `board.memberRole` or `board.memberRemove` with `via: group`.
