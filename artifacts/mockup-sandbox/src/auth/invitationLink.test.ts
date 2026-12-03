import assert from "node:assert/strict";
import test from "node:test";
import { readInvitationLink } from "./invitationLink.ts";

const origin = "https://dashboard.example.test";

test("emailed invitation extracts the query token without creating a fragment", () => {
  const link = readInvitationLink(`${origin}/accept-invitation?token=synthetic-invite&language=ar`);
  assert.equal(link?.token, "synthetic-invite");
  assert.equal(link?.cleanHref, `${origin}/?language=ar`);
});

test("legacy hash invitation still extracts its token and drops it from the address", () => {
  const link = readInvitationLink(`${origin}/?language=ar#/accept-invitation/legacy%2Btest`);
  assert.equal(link?.token, "legacy+test");
  assert.equal(link?.cleanHref, `${origin}/?language=ar`);
});

test("matching sources represent one invitation", () => {
  const link = readInvitationLink(`${origin}/accept-invitation?token=synthetic#/accept-invitation/synthetic`);
  assert.equal(link?.token, "synthetic");
  assert.equal(link?.cleanHref, `${origin}/`);
});

test("conflicting, repeated and empty tokens do not enable acceptance", () => {
  for (const path of [
    "/accept-invitation?token=first#/accept-invitation/second",
    "/?token=first#/accept-invitation/second",
    "/accept-invitation?token=synthetic&token=synthetic",
    "/accept-invitation?token=",
    "/accept-invitation",
  ]) {
    const link = readInvitationLink(origin + path);
    assert.equal(link?.token, "");
    assert.equal(link?.cleanHref, `${origin}/`);
  }
});

test("unrelated routes never accept a query token", () => {
  for (const path of [
    "/?token=unrelated",
    "/preview/asab/CompanyDashboard?token=unrelated",
    "/prefix/accept-invitation?token=unrelated",
    "/accept-invitations?token=unrelated",
  ]) {
    assert.equal(readInvitationLink(origin + path), null);
  }
});

test("a different hash route still wins on the invitation pathname and sheds the token", () => {
  const link = readInvitationLink(`${origin}/accept-invitation?token=unrelated#/onboarding`);
  assert.equal(link?.token, null);
  assert.equal(link?.cleanHref, `${origin}/#/onboarding`);
});

test("malformed legacy URI encoding is treated as an invalid invitation", () => {
  const link = readInvitationLink(`${origin}/#/accept-invitation/%GG`);
  assert.equal(link?.token, "");
  assert.equal(link?.cleanHref, `${origin}/`);
});

test("the exact invitation path can be mounted under the configured app base", () => {
  const link = readInvitationLink(`${origin}/dashboard/accept-invitation/?token=synthetic`, "/dashboard");
  assert.equal(link?.token, "synthetic");
  assert.equal(link?.cleanHref, `${origin}/dashboard/`);
});
