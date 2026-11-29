// `xcodebuild` as fake-xcrun.mjs answers it (its launcher is the fake folder's
// `xcodebuild`, and `xcrun xcodebuild` reaches the same code), from
// `xcode.json { version, build, license, firstLaunch }` in the fake's state:
//
//   xcodebuild -version                 "Xcode <version>\nBuild version <build>"
//   xcodebuild -license check           exit 0 when `license` is true, else 1
//   xcodebuild -checkFirstLaunchStatus  exit 0 when `firstLaunch` is true, else 69
//
// Without xcode.json it answers as the Command Line Tools do: exit 1, "requires
// Xcode". WebDriverAgent's build-for-testing and test-without-building come with
// the WDA driver (stage 2, Part 3).
export function xcodebuild(args, { read, out, fail }) {
  const xcode = read("xcode.json", null);
  if (!xcode)
    return fail(
      1,
      "xcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance",
    );
  if (args[0] === "-version")
    return out(`Xcode ${xcode.version}\nBuild version ${xcode.build}\n`);
  if (args[0] === "-license" && args[1] === "check")
    return xcode.license === false
      ? fail(
          1,
          "You have not agreed to the Xcode license agreements. Please run 'sudo xcodebuild -license' from within a Terminal window to review and agree to the Xcode and Apple SDKs license.",
        )
      : undefined;
  if (args[0] === "-checkFirstLaunchStatus")
    return xcode.firstLaunch === false ? fail(69, "") : undefined;
  return fail(64, `fake xcodebuild: unsupported ${args.join(" ")}`);
}
