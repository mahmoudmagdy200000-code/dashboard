export function readInvitationLink(href: string, basePath = "") {
  const url = new URL(href);
  const invitePath = `${basePath}/accept-invitation`;
  const pathInvite = url.pathname === invitePath || url.pathname === `${invitePath}/`;
  const hashInvite = url.hash.startsWith("#/accept-invitation/");
  if (!pathInvite && !hashInvite) return null;

  const queryTokens = url.searchParams.getAll("token");
  const hashToken = hashInvite ? readHashToken(url.hash) : "";
  let token: string | null = null;
  if (hashInvite) {
    token = queryTokens.length === 0 || (queryTokens.length === 1 && queryTokens[0] === hashToken)
      ? hashToken
      : "";
    url.hash = "";
  } else if (!url.hash) {
    token = queryTokens.length === 1 ? queryTokens[0] : "";
  }

  url.searchParams.delete("token");
  if (pathInvite) url.pathname = `${basePath}/`;

  return { token, sourceHref: href, cleanHref: url.href };
}

function readHashToken(hash: string): string {
  const match = hash.match(/^#\/accept-invitation\/([^/?#]+)/);
  try {
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return "";
  }
}
