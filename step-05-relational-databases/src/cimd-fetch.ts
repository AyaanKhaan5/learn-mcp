// Transport for Client ID Metadata Documents. The URL comes from an unauthenticated
// caller, so it is treated as hostile. Workers cannot pin DNS answers; the
// `global_fetch_strictly_public` flag keeps fetch() on the public internet.
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function isForbiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host.startsWith("[") || // IPv6 literal
    /^\d+(\.\d+){3}$/.test(host) || // IPv4 literal
    !host.includes(".") || // localhost and other single-label names
    /\.(localhost|local|internal)$/.test(host)
  );
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "https:" || url.username || url.password || isForbiddenHost(url.hostname)) {
    throw new TypeError("Refusing to fetch client metadata from this URL");
  }
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers,
    signal: init?.signal,
    redirect: "manual",
  });
  // 304 Not Modified must pass: the CIMD plugin revalidates with If-None-Match.
  if (REDIRECTS.has(response.status)) {
    throw new TypeError("Refusing a redirect while fetching client metadata");
  }
  return response;
}
