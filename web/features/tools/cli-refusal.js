/**
 * The CLI version behind a refused launch, for CliVersionNotice: the server's
 * `updateRequired` detail (`{ tool, found, required }`), or its `versionUnsupported`
 * detail marked `unsupported` (`{ tool, found, minimum, unsupportedFrom }`); null
 * for any other error.
 */
export function refusedCli(error) {
  if (error?.updateRequired) return error.updateRequired;
  if (error?.versionUnsupported)
    return { ...error.versionUnsupported, unsupported: true };
  return null;
}
