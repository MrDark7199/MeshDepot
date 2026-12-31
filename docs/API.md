# MeshDepot - API

MeshDepot is one Go program with a SQLite database. It serves the app and the API from the same
address, and the app uses nothing but this API.

**Every endpoint is described in [openapi.yaml](openapi.yaml)**, with its parameters and answers.
A test compares that file with the program, so no endpoint is missing there and none is left over.
Open it in any OpenAPI viewer, for example the [Swagger Editor](https://editor.swagger.io). This
page explains what holds for all of them.

## Address

All paths start with `/api/v1`:

```bash
curl http://your-server:9000/api/v1/health
```

## Signing in

`POST /auth/login` answers with the account and sets the session cookie `PHPSESSID`. The name is a
leftover; there is no PHP behind it.

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"email": "rosa", "password": "…", "remember": true}' \
  http://your-server:9000/api/v1/auth/login

curl -b cookies.txt 'http://your-server:9000/api/v1/designs?search=vase'
```

`email` takes the name of the account as well. An account with a second factor gets a
`pending_token` instead of the cookie, which goes to `/auth/totp/verify` or one of the
`/auth/second-factor` endpoints together with the code.

Without a session only these work: health and version, signing in and setting up the administrator,
the pictures of accounts and designs, share links, and the short-lived links a slicer opens.

**API keys** are for the browser extension. They are created in the settings, sent as
`Authorization: Bearer mdp_…`, and work for `/imports/browser` only. That endpoint takes no cookie, and from outside the own network it wants
https.

A request that changes something with a session cookie is refused when it comes from another website.

## Answers

Everything is JSON, apart from files and pictures. An answer has the data in `data`:

```json
{ "success": true, "message": "OK", "data": { "items": [], "total": 0 } }
```

An error has a key that the app translates. Some carry a detail after a colon:

```json
{ "error": "error.platform_credentials_required:printables" }
```

The texts for all keys are in [en.ts](../frontend/src/i18n/en.ts).

| Status | Meaning |
| --- | --- |
| 401 | Not signed in |
| 403 | Signed in, but not allowed, or a new password or second factor is due first |
| 404 | Does not exist, or belongs to somebody else |
| 409 | Does not fit the current state, such as a name that is taken |
| 422 | Something in the request is missing or invalid |
| 429 | Too many attempts, try again later |

## Ids

Designs and accounts are addressed by a random public id, not by a number.
