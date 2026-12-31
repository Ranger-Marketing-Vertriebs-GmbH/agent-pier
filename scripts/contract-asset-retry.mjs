// For the scripts that fetch a contract's pinned files in CI (android-device-assets.mjs,
// assistant-embedding-assets.mjs): a release run needs those contracts, so there an
// outage of the download host is waited out before it fails the job.
const minute = 60_000;
/** Before the second, third and fourth round; the jobs' time limits allow for them. */
const pauses = [1, 3, 5].map((minutes) => minutes * minute);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `ensure` again after a pause when a download failed or stalled; it continues
 * the partial file. Any other failure, such as a wrong checksum, is thrown at once: a
 * pause does not heal it.
 */
export async function ensureWithPauses(ensure, { log = console.log, wait = pause } = {}) {
  for (let round = 0; ; round++)
    try {
      return await ensure();
    } catch (error) {
      if (
        round === pauses.length ||
        !/^[A-Z]+_DOWNLOAD_(FAILED|STALLED)$/.test(error?.code || "")
      )
        throw error;
      log(`${error.code}: trying again in ${pauses[round] / minute} min.`);
      await wait(pauses[round]);
    }
}
