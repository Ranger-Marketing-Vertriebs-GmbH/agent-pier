// MediaError codes (HTML): 1 aborted, 2 network, 3 decode, 4 source not supported.
const DECODE = 3;
const SRC_NOT_SUPPORTED = 4;

/**
 * Why a player stopped: "unsupported" when the browser cannot play the format,
 * "load" when the file could not be fetched. Browsers report a failed request before
 * any metadata as "source not supported" too, so that case asks the same route for
 * one byte: a file that answers is a format the browser cannot play.
 */
export async function mediaFailure(error, src, fetchImpl = globalThis.fetch) {
  if (error?.code === DECODE) return "unsupported";
  if (error?.code !== SRC_NOT_SUPPORTED) return "load";
  try {
    const response = await fetchImpl(src, {
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
    });
    await response.body?.cancel?.();
    return response.ok ? "unsupported" : "load";
  } catch {
    return "load";
  }
}
