export const devicesCopy = {
  title: "Android devices",
  // The menu entry and the page that holds everything about Android devices.
  area: "Devices",
  intro:
    "Phones for agents and sessions to test apps and websites on: emulated Android phones that run on this computer in Google's Android Emulator (a running one uses about 3 to 6 GB of memory), real Android phones plugged into a computer you pair under Computers, and the iOS Simulators of a paired Mac with Xcode.",
  loading: "Loading Android devices …",
  installation: {
    group: "Installation",
    label: "Android Emulator, platform tools, system image and scrcpy server",
    description: (download, disk) =>
      `Downloaded from Google and GitHub into AgentPier's data directory: ${download} to download, ${disk} on disk. Nothing is installed outside it, and your own Android setup stays untouched.`,
    states: {
      absent: "Not installed",
      downloading: "Downloading",
      unpacking: "Unpacking",
      checking: "Checking",
      removing: "Uninstalling",
      installed: "Installed",
      failed: "Failed",
      unavailable: "Not available",
    },
    components: {
      platformTools: "platform tools",
      emulator: "emulator",
      image: "system image",
      scrcpy: "scrcpy server",
    },
    downloading: (component, received, total) =>
      `Downloading the ${component}: ${received} of ${total}`,
    unpacking: (component) => `Unpacking the ${component}`,
    checking: (component) => `Checking the ${component}`,
    starting: "Starting the download",
    removing: "Deleting the devices and the Android components",
    updating:
      "A newer version is being installed. Devices cannot start until it is done.",
    versions: (emulator, platformTools, image, scrcpy) =>
      `Emulator ${emulator}, platform tools ${platformTools}, system image ${image}, scrcpy server ${scrcpy}`,
    versionUnknown: "not installed",
    updateFailed: (reason) =>
      `The update to the current versions failed, and the installed versions stay in use. ${reason}`,
    updatePending:
      "This AgentPier version uses newer components. Update them here, or they update at the next start of AgentPier while no device is running.",
    helperPending:
      "The scrcpy server is not installed yet. Until then a device's view shows pictures instead of video, and only plain ASCII text can be typed on a device. Update here to install it; the dialog lists its licence. AgentPier does not install it by itself.",
    requested:
      "The installation was requested by the installer and starts with the next start of AgentPier. You can also start it here.",
    install: "Install …",
    installHint: (download) =>
      `Downloads ${download} from Google and GitHub after you confirm.`,
    retry: "Try again …",
    retryHint: "Continues the download where it stopped.",
    update: "Update …",
    updateHint: "Installs the versions this AgentPier version uses.",
    cancel: "Cancel installation",
    cancelHint: "What is downloaded so far stays for the next attempt.",
    remove: "Uninstall …",
    removeHint: "Deletes the Android components and every device.",
    removeBusyHint: "Stop every device first.",
    waitHint: "In progress",
  },
  installDialog: {
    title: "Install Android devices?",
    body: (download, disk, host) =>
      `AgentPier downloads four components from ${host} into its data directory: ${download} to download, ${disk} on disk. A started download continues after an interruption.`,
    componentsLabel: "What is downloaded",
    emulator: (version) => `Android Emulator ${version}`,
    platformTools: (version) => `Android SDK Platform-Tools ${version} (adb)`,
    image: (api, abi) =>
      `Google APIs system image for Android API ${api} (${abi}), without the Play Store`,
    scrcpy: (version) =>
      `scrcpy server ${version} (Genymobile, from GitHub): runs on a device for the video view and for typing any text`,
    terms:
      "Google provides the Android components under its own terms, Genymobile the scrcpy server under the Apache License 2.0. By installing you accept them:",
    notRedistributed:
      "AgentPier passes none of these files on. Each further device needs about 4 GB on disk.",
    confirm: "Accept and install",
  },
  removeDialog: {
    title: "Uninstall Android devices?",
    body: (count) =>
      count === 1
        ? "This deletes the Android components and your 1 device with everything on it: its apps, logins and files. This cannot be undone."
        : `This deletes the Android components and your ${count} devices with everything on them: their apps, logins and files. This cannot be undone.`,
    bodyEmpty:
      "This deletes the Android components from the data directory. There are no devices.",
    confirm: "Uninstall",
  },
  list: {
    group: "Devices",
    add: "+ New device",
    summary: (total, maxDevices, running, maxRunning) =>
      `${total} of ${maxDevices} devices, ${running} of ${maxRunning} running`,
    empty: "No devices yet. Create one with “New device”.",
    emptyNotInstalled: "Install the Android components under Devices to create devices.",
    emptyUnavailable: "This computer cannot run Android devices.",
    states: {
      stopped: "Stopped",
      starting: "Starting",
      running: "Running",
      stopping: "Stopping",
      failed: "Failed",
      resetting: "Resetting",
      deleting: "Deleting",
    },
    creatorOwner: "Created by you",
    creatorAgent: (name) => `Created by agent ${name}`,
    creatorSession: (name) => `Created by session ${name}`,
    creatorGone: "creator no longer exists",
    creatorAgentGone: "Created by an agent that no longer exists",
    creatorSessionGone: "Created by a session that no longer exists",
    assigned: (names) => `Assigned to ${names}`,
    assignedAgent: (name) => `agent ${name}`,
    assignedSession: (name) => `session ${name}`,
    assignedPassed: (name, lead) => `${name} (passed on by ${lead} for a task)`,
    assignedPassedUnnamed: (name) => `${name} (passed on by its lead agent for a task)`,
    assignedMore: (names, more) => `Assigned to ${names} and ${more} more`,
    assignedManage: (name) => `${name} (may reset and delete)`,
    assignedNone: "Not assigned",
    size: (size) => `${size} on disk`,
    held: "You are holding this device",
    heldUntil: (time) => `You control this device until ${time}`,
    recentUsers: (names) => `Recently used by ${names}`,
    viewers: (count) => (count === 1 ? "1 open view" : `${count} open views`),
    imageOutdated:
      "This device uses an earlier system image. It still starts; a reset moves it to the current image.",
    imageOutdatedBlocked:
      "This device uses an earlier system image. It still starts, but it can only be reset once the installation below is up to date.",
    start: "Start",
    stop: "Stop",
    reset: "Reset …",
    delete: "Delete …",
    startNamed: (name) => `Start ${name}`,
    stopNamed: (name) => `Stop ${name}`,
    resetNamed: (name) => `Reset ${name} …`,
    deleteNamed: (name) => `Delete ${name} …`,
    actionsLabel: (name) => `Actions for ${name}`,
    createBlocked: (maxDevices) =>
      `The limit of ${maxDevices} devices is reached. Delete a device or raise the limit below.`,
    // A real phone of a paired computer (a device bridge).
    phoneOn: (computer) => `Phone on ${computer}`,
    phoneOnUnknown: "Phone on a computer that is no longer paired",
    // A real iPhone of a paired Mac (the device source `iphone`).
    iphoneOn: (computer) => `iPhone on ${computer}`,
    iphoneOnUnknown: "iPhone on a Mac that is no longer paired",
    phoneStates: { online: "Connected", offline: "Not connected" },
    phoneUseOnly:
      "Agents and sessions may use this phone; it is never reset or deleted here.",
    remove: "Remove …",
    removeNamed: (name) => `Remove ${name} …`,
    // An iOS Simulator of a paired Mac (a device bridge with Xcode).
    simulatorOn: (computer) => `iOS Simulator on ${computer}`,
    simulatorOnUnknown: "iOS Simulator on a Mac that is no longer paired",
    simulatorFound: "Found on the Mac, for use only",
    simulatorAway: "Not available",
    simulatorUseOnly:
      "AgentPier did not create this simulator: agents and sessions may use it, and it is never reset or deleted here.",
  },
  removePhoneDialog: {
    title: (name) => `Remove phone “${name}”?`,
    body: "The phone is no longer a device here: agents and sessions lose it, and its grants are deleted. Nothing on the phone itself changes. It stays under its computer, where you can add it again.",
    confirm: "Remove now",
  },
  removeIphoneDialog: {
    title: (name) => `Remove iPhone “${name}”?`,
    body: "The iPhone is no longer a device here: agents and sessions lose it, and its grants are deleted. If it is connected to its Mac now, the Mac removes AgentPier's own UI driver app (WebDriverAgent) from it; otherwise that app stays on the iPhone until you delete it there. Nothing else on the iPhone changes: your apps, files and settings stay. It stays under its Mac, where you can add it again.",
    confirm: "Remove now",
  },
  removeSimulatorDialog: {
    title: (name) => `Remove simulator “${name}”?`,
    body: "The simulator is no longer a device here: agents and sessions lose it, and its grants are deleted. It stays on the Mac as it is, with its apps and files, and you can add it again under its computer.",
    confirm: "Remove now",
  },
  resetSimulatorDialog: {
    title: (name) => `Reset simulator “${name}”?`,
    body: "The simulator is erased on its Mac and goes back to its factory state: every app, login and file on it is deleted. Its name stays, and so does who may use it. A booted simulator is shut down first.",
    confirm: "Reset now",
  },
  deleteSimulatorDialog: {
    title: (name) => `Delete simulator “${name}”?`,
    body: "The simulator is deleted on its Mac with everything on it: its apps, logins and files. A booted simulator is shut down first. This cannot be undone.",
    confirm: "Delete now",
  },
  createDialog: {
    title: "New device",
    name: "Name",
    nameHint:
      "1 to 40 characters. The device is a phone with Android 16, 720 × 1600 pixels, and needs about 4 GB on disk once it has started.",
    placeholder: "Test phone",
    submit: "Create device",
  },
  resetDialog: {
    title: (name) => `Reset device “${name}”?`,
    body: "The device goes back to its factory state: every app, login and file on it is deleted. Its name stays, and so does who may use it. A running device is stopped first.",
    confirm: "Reset now",
  },
  deleteDialog: {
    title: (name) => `Delete device “${name}”?`,
    body: "The device and everything on it are deleted: its apps, logins and files. A running device is stopped first. This cannot be undone.",
    confirm: "Delete now",
  },
  limits: {
    group: "Limits",
    maxDevices: "Devices in total",
    maxDevicesSub: "1 to 20. Each device takes about 4 GB on disk.",
    maxRunning: "Devices running at once",
    maxRunningSub:
      "1 to 5. Each running device uses about 3 to 6 GB of memory. At the limit, starting another device stops the one that was unused longest.",
    idle: "A running device stops by itself after 15 minutes without use, and all devices stop when AgentPier stops.",
    invalid: "Enter 1 to 20 devices in total and 1 to 5 running at once.",
    save: "Save limits",
  },
  // Why a device bridge cannot serve phones (its hello's `capabilities.android.problem`,
  // client/adb-tools.js); `version` is the pinned platform-tools version.
  adbProblems: {
    ADB_TERMS_NOT_ACCEPTED: (version) =>
      `This computer has no adb of the version AgentPier uses, and Google's terms for its platform tools were not accepted at pairing. Pair again with --accept-android-terms, or install platform-tools ${version}.`,
    ADB_PLATFORM_UNSUPPORTED: (version) =>
      `Google offers no pinned platform tools for this computer. Install platform-tools ${version} there, so that adb is on its PATH.`,
    ADB_VERSION_MISMATCH: (version) =>
      `The adb on this computer is not of the version AgentPier uses, and none can be downloaded for it. Install platform-tools ${version} there.`,
    ADB_PORT_IN_USE:
      "The bridge's adb port is used by another program, for example a second bridge on this computer. Give this bridge another port with AGENTPIER_DEVICE_BRIDGE_ADB_PORT, or stop the other one.",
    ADB_DOWNLOADING:
      "The bridge is downloading Google's platform tools. Phones are offered once they are in place.",
    ADB_SETUP_FAILED:
      "The bridge could not prepare its folders for adb (a full disk or missing permissions). Check its log and restart it.",
    ADB_DOWNLOAD_FAILED:
      "The bridge could not download Google's platform tools. It tries again at its next start.",
    ADB_SERVER_FAILED:
      "The bridge's own adb server did not start. Another program may use its port (47680); restart the bridge.",
    LOCAL_NETWORK_BLOCKED:
      "The bridge cannot reach AgentPier on the local network, probably blocked by macOS Local Network privacy. On that Mac, allow the prompt that “node” may find devices on the local network; if you missed it, turn on “node” under System Settings › Privacy & Security › Local Network. The bridge then connects by itself within seconds.",
  },
  // The computers that offer their phones (device bridges, Devices › Computers).
  bridges: {
    group: "Computers",
    hint: "A computer with Android phones plugged in (USB, or wireless debugging) runs AgentPier's device bridge and offers its phones here, and a Mac with Xcode its iOS Simulators and the iPhones connected to it. You choose which phones, simulators and iPhones become devices for agents and sessions. macOS and Linux; the bridge downloads adb itself once you accept Google's terms.",
    pair: "+ Pair a computer",
    nothingToAdd:
      "No phone can be added right now. Plug one in with USB debugging on and confirm its prompt, or pair a computer first.",
    empty:
      "No computer is paired yet. Pair one with “Pair a computer” to use the Android phones plugged into it.",
    states: { online: "Connected", offline: "Offline", "needs-update": "Needs update" },
    os: { darwin: "macOS", linux: "Linux" },
    system: (os, arch) => `${os} (${arch})`,
    lastSeen: (time) => `Last seen ${time}`,
    neverSeen: "Not connected yet",
    update: {
      current: "Bridge up to date",
      updating: "Updating the bridge …",
      outdated:
        "A new bridge version is waiting until no phone of this computer is in use.",
      manual:
        "A new bridge version is available. Automatic updates are off on this computer.",
      failed:
        "The last bridge update failed on this computer and was rolled back to its earlier version.",
      nodeFailed: (version, previous) =>
        previous
          ? `Node.js ${version} failed on this computer and was rolled back to Node.js ${previous}.`
          : `Node.js ${version} failed on this computer and was rolled back.`,
      nodeRefused: (version, reason) =>
        `Node.js ${version} could not be installed on this computer. ${reason}`,
    },
    node: (version) => `Node.js ${version}`,
    updateNow: "Update now",
    updateNamed: (name) => `Update ${name} now`,
    updateAgain: "Try again …",
    updateAgainNamed: (name) => `Try the update on ${name} again …`,
    retryDialog: {
      title: (name) => `Try the update on “${name}” again?`,
      body: "This update failed on this computer before: it was rolled back, or its Node.js could not be installed. If it fails again, the computer keeps the version it runs now.",
      confirm: "Try again now",
    },
    rename: "Rename …",
    renameNamed: (name) => `Rename ${name} …`,
    renameDialog: {
      title: "Rename computer",
      name: "Name",
      hint: "1 to 64 characters. The phones keep their own names.",
      submit: "Save name",
    },
    unpair: "Unpair …",
    unpairNamed: (name) => `Unpair ${name} …`,
    unpairDialog: {
      title: (name) => `Unpair “${name}”?`,
      body: "The computer can no longer connect: its bridge stops and turns its autostart off. Pair it again to use it.",
      phones: (names) =>
        `These phones are forgotten as devices, and agents and sessions lose them: ${names}.`,
      simulators: (names) =>
        `These simulators are forgotten as devices, and agents and sessions lose them: ${names}.`,
      iphones: (names) =>
        `These iPhones are forgotten as devices, and agents and sessions lose them: ${names}. The Mac first removes AgentPier's UI driver app from those connected to it now; on the others it stays until you delete it on the iPhone. Nothing else on them changes.`,
      iphonesOffline: (names) =>
        `These iPhones are forgotten as devices, and agents and sessions lose them: ${names}. The Mac is offline, so AgentPier's UI driver app stays on them until you delete it on the iPhone. Nothing else on them changes.`,
      created: (names) =>
        `The simulators AgentPier created on this Mac stay on it with everything on them: ${names}. Delete them in Xcode if you no longer need them; paired again, they are AgentPier's once you add them.`,
      confirm: "Unpair",
    },
    // A Mac's UI driver for real iPhones (its hello's `ios-device` capability, `wda`).
    iphoneWda: {
      absent:
        "WebDriverAgent, which reads and operates the iPhones' screens, is built on this Mac with your Apple team at the first use.",
      downloading: "Downloading WebDriverAgent's source from GitHub …",
      building: "Building WebDriverAgent for the iPhones with your Apple team …",
      ready: (version) => `WebDriverAgent ${version} built for the iPhones`,
      WDA_DOWNLOAD_FAILED:
        "WebDriverAgent's source could not be downloaded from GitHub, so the iPhones' screens cannot be read or operated. Check the Mac's internet connection, then try again.",
      WDA_BUILD_FAILED:
        "Xcode could not build WebDriverAgent for the iPhones. The bridge's log on that Mac names the build log; try again once the cause is fixed.",
      WDA_SIGNING_FAILED:
        "Xcode could not sign WebDriverAgent with your team. This Mac may have no Apple Development certificate with its private key: create or fix it in Xcode › Settings › Accounts › Manage Certificates. Also check that your team can register the iPhone, then try again.",
      WDA_KEYCHAIN_LOCKED:
        "Signing needs the Mac's login keychain. Start the bridge from your logged-in desktop (its autostart), not over SSH, and let codesign use your signing key: run this command once in Terminal on that Mac (it asks for your login password), then try again.",
      WDA_FAILED:
        "WebDriverAgent could not be built for the iPhones. The bridge's log on that Mac names the cause; try again once it is fixed.",
      keychainCommand: "The command for Terminal on the Mac",
      XCODE_NO_ACCOUNT:
        "Xcode found no account to sign with. Sign in to your paid Apple developer team in Xcode › Settings › Accounts, then try again.",
      retry: "Try again",
      retryNamed: (name) => `Build WebDriverAgent for iPhones on ${name} again`,
    },
    // A Mac's real iPhones (its hello's `ios-device` capability and `iphones`).
    iphones: {
      ready: (team) => `iPhones: ready (team ${team})`,
      building: "iPhones: building the UI driver …",
      driverFailed: "iPhones: the UI driver could not be built",
      unavailable: "iPhones: not ready",
      offline: "iPhones: the Mac is offline",
      problems: {
        XCODE_MISSING:
          "Install Xcode from the App Store to use iPhones. The Command Line Tools are not enough.",
        XCODE_LICENSE: "Open Xcode once and accept its licence.",
        XCODE_FIRST_LAUNCH: "Open Xcode once so it can finish installing its components.",
        DEVICECTL_FAILED: "Xcode's device tools did not answer. Restart the bridge.",
        XCODE_NO_ACCOUNT:
          "Sign in to Xcode with your Apple developer account (Xcode › Settings › Accounts).",
        TEAM_NOT_SET: "Choose your Apple developer team.",
        TEAM_FREE:
          "Free Apple IDs cannot sign the UI driver. Sign in to Xcode with a paid Apple developer account and choose its team.",
        TEAM_UNKNOWN: (id) =>
          `Xcode on this computer no longer lists team ${id}. Sign in to it in Xcode › Settings › Accounts, or choose another team.`,
      },
      team: "Apple team",
      teamHint:
        "Signs AgentPier's UI driver (WebDriverAgent) for the iPhones on this Mac. Only the paid teams Xcode lists here are offered.",
      teamNone: "None",
      teamOption: (name, id) => `${name} (${id})`,
      teamUnlisted: (id) => `${id} (not listed by Xcode)`,
      label: (name) => `iPhones on ${name}`,
      empty: "No iPhone found. Connect one to this Mac with a cable and unlock it.",
      nothingToAdd:
        "No iPhone can be added right now. Connect one to a paired Mac with a cable, trust the Mac on it, turn on Developer Mode, and choose your Apple team on the Mac's entry.",
      add: "Add iPhone …",
      addNamed: (name) => `Add ${name} …`,
      added: (name) => `Added as ${name}`,
      ios: (version) => `iOS ${version}`,
      transports: { usb: "USB", network: "Network" },
      states: {
        ready: "Ready",
        unpaired: "Not trusted",
        "developer-mode-off": "Developer Mode off",
        preparing: "Preparing",
        "os-too-old": "iOS too old",
        disconnected: "Not connected",
      },
      steps: {
        unpaired: "Unlock the iPhone and tap Trust on it.",
        "developer-mode-off":
          "Turn on Settings › Privacy & Security › Developer Mode on the iPhone, then restart it.",
        preparing: "Preparing the iPhone for development …",
        "os-too-old": "Needs iOS 17 or later.",
        disconnected: "Not connected. Plug it into this Mac with a cable and unlock it.",
      },
      noTeamSelect:
        "No Mac offers an Apple team right now. Pair a Mac with Xcode, sign in there to your paid Apple developer account (Xcode › Settings › Accounts), and keep it online.",
      noFound:
        "No paired Mac serves iPhones right now. Pair a Mac with Xcode and keep it online, then connect the iPhone to it by cable.",
      retryWaits:
        "Nothing was built: the Mac builds the UI driver only for an iPhone that is ready and connected to it by cable. Connect one, unlock it, then try again.",
      needsSigning:
        "This Mac cannot sign for iPhones yet. Its iPhones line above says what to do.",
    },
    // A Mac's iOS Simulators (its hello's `ios-simulator` capability).
    ios: {
      ready: (xcode, runtimes) => `iOS Simulators: ready (Xcode ${xcode}, ${runtimes})`,
      unavailable: "iOS Simulators: not available",
      offline: "iOS Simulators: the Mac is offline",
      problems: {
        XCODE_MISSING:
          "Install Xcode from the App Store. The Command Line Tools are not enough.",
        XCODE_LICENSE: "Open Xcode once and accept its licence.",
        XCODE_FIRST_LAUNCH: "Open Xcode once so it can finish installing its components.",
        NO_RUNTIME: "Install an iOS Simulator runtime in Xcode › Settings › Components.",
        SIMCTL_FAILED: "The Simulator tools did not answer. Restart the bridge.",
        IOS_SETUP_FAILED: "The Simulator tools did not answer. Restart the bridge.",
      },
      wda: {
        absent:
          "WebDriverAgent, which reads and operates the simulators' screens, is downloaded from GitHub at the first use.",
        downloading: "Downloading WebDriverAgent from GitHub …",
        ready: (version) => `WebDriverAgent ${version} ready`,
        WDA_DOWNLOAD_FAILED:
          "WebDriverAgent could not be downloaded from GitHub, so the simulators' screens show as screenshots and take no taps or typing. Check the Mac's internet connection, then try again.",
        WDA_FAILED:
          "WebDriverAgent did not start on a simulator. It is tried again at the next use; if it keeps failing, look at the bridge's log on that Mac.",
        retry: "Try again",
        retryNamed: (name) => `Download WebDriverAgent on ${name} again`,
      },
      apps: "Simulator apps",
      appsNamed: (name) => `Simulator apps on ${name}`,
      appsHint:
        "Lets agents and sessions install apps and copy files onto these simulators. An app on a simulator runs as your user on that Mac.",
      limits: (created, maxCreated, running, maxRunning) =>
        `${created} of ${maxCreated} simulators created by AgentPier, ${running} of ${maxRunning} running on this Mac`,
      create: "New simulator …",
      createNamed: (name) => `New simulator on ${name} …`,
    },
    simulators: {
      label: (name) => `iOS Simulators on ${name}`,
      empty: "No simulator found. Create one with “New simulator”, or in Xcode.",
      emptyXcode: "No simulator found. Create one in Xcode on that Mac.",
      nothingToAdd:
        "No simulator can be added right now. Pair a Mac with Xcode, or create a simulator with “New simulator”.",
      add: "Add simulator …",
      addNamed: (name) => `Add ${name} …`,
      added: (name) => `Added as ${name}`,
      created: "Created by AgentPier",
      states: {
        booted: "Booted",
        shutdown: "Shut down",
        booting: "Booting",
        "shutting-down": "Shutting down",
      },
      unavailable:
        "Its iOS runtime is no longer installed on the Mac, so it cannot be added. Install it again in Xcode › Settings › Components.",
    },
    kit: {
      downloading:
        "AgentPier is downloading scrcpy's server for phones from GitHub (Apache License 2.0).",
    },
    found: {
      label: (name) => `Phones on ${name}`,
      empty:
        "No phone found. Plug one in with USB debugging on, or connect one for wireless debugging (agentpier-device-bridge adb connect).",
      offlineEmpty: "The phones show once the computer is connected.",
      add: "Add phone …",
      addNamed: (name) => `Add ${name} …`,
      added: (name) => `Added as ${name}`,
      android: (version) => `Android ${version}`,
      transports: { usb: "USB", wifi: "Wi-Fi" },
      reasons: {
        unauthorized:
          "Allow USB debugging on the phone: unlock it and confirm the prompt for this computer.",
        offline:
          "adb reports the phone as offline. Unplug it and plug it in again, or turn USB debugging off and on.",
        unidentified: "The phone reports no usable serial number, so it cannot be added.",
        ambiguous:
          "Another phone on this computer reports the same serial number, so AgentPier cannot tell them apart. Connect only one of them.",
      },
    },
  },
  pairDialog: {
    title: "Pair a computer",
    intro:
      "Pair the computer your Android phone is plugged into (macOS or Linux). The bridge runs there as your user and needs no administrator rights.",
    step1: "1. On that computer, run this command in a terminal:",
    step2:
      "2. It installs the bridge, pairs it with this code and starts it by itself, also after every login.",
    address: "Address the computer uses",
    via: {
      tailscale: "Tailscale",
      network: "LAN (plain HTTP)",
      local: "This computer",
    },
    plainHttp:
      "This address is not encrypted: the bridge's token travels unencrypted on your local network. Use it only on a network you trust, or reach AgentPier over Tailscale.",
    terms: (version) =>
      `Let the bridge download Google's Android SDK Platform-Tools ${version} (adb) on that computer. I accept Google's terms:`,
    termsOff: (version) =>
      `Without this, the bridge uses an adb ${version} already on that computer, or serves no phones.`,
    commandLabel: "Pairing command",
    copied: "Copy command",
    steps: "Step by step",
    stepsHint:
      "To read the script before it runs: download it, run it (it installs only), then pair.",
    expires: (clock) => `The code is valid for ${clock}.`,
    states: {
      waiting: "Waiting for the computer …",
      paired: (name) => `Paired: ${name}. Waiting for it to connect …`,
      connected: (name) => `Connected: ${name}. Its phones show under Computers.`,
      expired: "This code expired. Make a new one.",
    },
    making: "Making a pairing code …",
    again: "Make a new code",
    done: "Done",
  },
  addPhoneDialog: {
    title: (name) => `Add phone “${name}”?`,
    warning:
      "Agents and sessions you give this phone to reach everything on it: all apps, all files and a shell. Add only a phone you mean to share with them.",
    name: "Name",
    hint: "1 to 40 characters. Then give the phone to agents and sessions under its Access, or in a session's Android devices.",
    useOnly:
      "A phone is never reset or deleted from AgentPier: agents and sessions may only use it.",
    submit: "Offer to agents and sessions",
  },
  addIphoneDialog: {
    title: (name) => `Add iPhone “${name}”?`,
    warning:
      "Agents and sessions you give this iPhone to can open and operate every app on it, read and write the files of apps you built for development, and install apps signed for it. AgentPier never erases this iPhone or deletes your apps. Keep it unlocked while agents work: a locked iPhone can only be unlocked by you.",
    name: "Name",
    hint: "1 to 40 characters. Then give the iPhone to agents under its Access, and to a session in that session's devices.",
    useOnly:
      "An iPhone is for use only: agents and sessions may use it, and it is never reset or deleted from AgentPier.",
    submit: "Offer to agents and sessions",
  },
  addSimulatorDialog: {
    title: (name) => `Add simulator “${name}”?`,
    warning:
      "Agents and sessions you give this simulator to reach all its apps and files. AgentPier never erases or deletes a simulator it did not create.",
    created:
      "AgentPier created this simulator on that Mac earlier, so it is AgentPier's again: it can be reset and deleted here.",
    name: "Name",
    hint: "1 to 40 characters. Then give the simulator to agents under its Access, and to a session in that session's devices.",
    submit: "Offer to agents and sessions",
  },
  createSimulatorDialog: {
    title: "New simulator",
    computer: "Mac",
    on: (name) => `On ${name}`,
    gone: (name) =>
      `${name} can no longer take a new simulator: it went offline, reached its limit, or its iOS Simulators stopped working. Close this dialog and choose another Mac.`,
    name: "Name",
    placeholder: "Test iPhone",
    nameHint:
      "1 to 40 characters. The simulator is created in the Mac's own simulator list, so it also shows in Simulator.app and Xcode there.",
    deviceType: "Device type",
    runtime: "iOS version",
    nothing:
      "No paired Mac can create a simulator right now. Pair a Mac with Xcode, or delete a simulator AgentPier created on a Mac that has reached its limit.",
    submit: "Create simulator",
  },
  // A limit of one Mac's simulators (DEVICE_LIMIT_* with `place`).
  simulatorLimits: {
    DEVICE_LIMIT_TOTAL: (max) =>
      `This Mac already has ${max} simulators AgentPier created, the most it takes. Delete one of them first.`,
    DEVICE_LIMIT_RUNNING: (max) =>
      `${max} simulators already run on this Mac, the most at once. Shut one of them down first.`,
  },
  codes: {
    DEVICE_NOT_FOUND: "This device no longer exists.",
    DEVICE_NAME_INVALID: "Enter a name of 1 to 40 characters.",
    DEVICE_NAME_TAKEN: "Another device already has this name. Choose a different one.",
    DEVICE_BRIDGE_OFFLINE: "The computer is not connected to AgentPier right now.",
    DEVICE_BRIDGE_UP_TO_DATE: "This computer already runs the current version.",
    DEVICE_BRIDGE_UPDATE_FAILED:
      "This version failed on this computer and was rolled back. Try it again only if you know why it failed.",
    DEVICE_BRIDGE_UPDATE_REFUSED:
      "The computer refused the update and keeps its version.",
    DEVICE_BRIDGE_UPDATE_IN_USE:
      "A phone of this computer is in use. It updates once the phone is free.",
    DEVICE_BRIDGE_UPDATE_PROBATION:
      "The computer is still trying out its last update. It updates again in a minute.",
    DEVICE_BRIDGE_NOT_BUILT:
      "This AgentPier has no device bridge build to offer. Build AgentPier again, then try once more.",
    DEVICE_BRIDGE_UPDATE_UNSUPPORTED:
      "This computer runs a development build of the bridge, which does not update itself.",
    DEVICE_BRIDGE_NOT_FOUND: "This computer is no longer paired.",
    DEVICE_BRIDGE_NAME_INVALID: "Enter a name of 1 to 64 characters.",
    DEVICE_BRIDGE_SIMULATOR_APPS_INVALID: "Say whether simulator apps are on or off.",
    DEVICE_BRIDGE_CONFIG_FAILED:
      "The bridge on that Mac could not read its settings. Restart it there with agentpier-device-bridge start.",
    DEVICE_BRIDGE_FAILED:
      "The bridge on that Mac could not apply this setting. Try again, or restart it there with agentpier-device-bridge start.",
    DEVICE_BRIDGE_TEAM_UNKNOWN:
      "Xcode on that Mac does not list this team as a paid Apple developer team. Sign in to the team in Xcode › Settings › Accounts and choose it again.",
    DEVICE_BRIDGE_UPDATE_OFF:
      "Automatic updates are off on this computer. Update it with “Update now”.",
    DEVICE_BRIDGE_UPDATE_FAILED_BEFORE:
      "This version failed on this computer before, so it was not tried again.",
    DEVICE_BRIDGE_UPDATE_BUSY: "The computer is already updating. Wait a moment.",
    DEVICE_BRIDGE_UPDATE_CURRENT: "This computer already runs the current version.",
    DEVICE_BRIDGE_UPDATE_DEVELOPMENT:
      "This computer runs a development build of the bridge, which does not update itself.",
    DEVICE_BRIDGE_UPDATE_DOWNLOAD:
      "The computer could not download the new version from AgentPier. It tries again later; check its connection.",
    DEVICE_BRIDGE_UPDATE_HASH_INVALID:
      "The update request was malformed, so the computer kept its version.",
    DEVICE_BRIDGE_UPDATE_HASH_MISMATCH:
      "The downloaded version did not match its checksum and was discarded. It is tried again later.",
    DEVICE_BRIDGE_UPDATE_INVALID:
      "The update request was malformed, so the computer kept its version.",
    DEVICE_BRIDGE_UPDATE_URL:
      "The update request named an address the computer does not accept, so it kept its version.",
    DEVICE_BRIDGE_UPDATE_SWAP:
      "The computer could not put the new version in place (a full disk or missing permissions) and kept its version.",
    DEVICE_BRIDGE_UPDATE_TOO_LARGE:
      "The new version was larger than the bridge accepts, so the computer kept its version.",
    DEVICE_BRIDGE_TIMEOUT: "The computer did not answer in time. Try again in a moment.",
    DEVICE_BRIDGE_UPDATE_NODE_INVALID:
      "AgentPier named a Node.js build the bridge does not accept, so the computer keeps its Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD:
      "The computer could not download Node.js from nodejs.org. Check its connection (or its proxy); it keeps its Node.js until the next version.",
    DEVICE_BRIDGE_UPDATE_NODE_TOO_LARGE:
      "The Node.js download was larger than the bridge accepts, so the computer keeps its Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_HASH_MISMATCH:
      "The downloaded Node.js did not match its checksum and was discarded. The computer keeps its Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_UNPACK:
      "The computer could not unpack Node.js (a full disk or missing permissions) and keeps its Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_BROKEN:
      "The new Node.js does not run on this computer (its system may be too old for it), so the computer keeps its Node.js.",
    DEVICE_BRIDGE_OUTDATED:
      "The computer runs an old version of the device bridge that this AgentPier no longer works with. Update the bridge on that computer.",
    DEVICE_BRIDGE_ADB_UNAVAILABLE:
      "adb cannot run on the computer this phone is connected to. That computer's entry says why.",
    DEVICE_PHONE_UNAUTHORIZED:
      "The phone has not allowed USB debugging for this computer yet. Unlock the phone and confirm the prompt.",
    DEVICE_PHONE_DISCONNECTED:
      "The computer does not see this phone right now. Check the cable, or the phone's wireless debugging.",
    DEVICE_BRIDGE_PHONE_NOT_FOUND:
      "The computer does not see this phone right now, or the phone has not allowed USB debugging yet. Plug it in, confirm the prompt on the phone, then try again.",
    DEVICE_BRIDGE_KIT_FAILED:
      "AgentPier could not download scrcpy's server for phones, so phones show pictures instead of video and take plain letters only. It tries again at the next pairing or restart.",
    DEVICE_LOCKED:
      "The phone is locked, so nothing was tapped, swiped or typed. Unlock it, then try again.",
    DEVICE_SIMULATOR_FAILED:
      "The Mac's simulator tool (simctl) reported an error. Try again; if it keeps failing, look at the simulator in Xcode on that Mac.",
    DEVICE_BRIDGE_SIMULATOR_APPS_OFF:
      "Installing apps and copying files onto this Mac's simulators is turned off. Turn on Simulator apps for that Mac under Devices › Computers.",
    DEVICE_SIMULATOR_NOT_OWNED:
      "This simulator was not created by AgentPier, so AgentPier never erases or deletes it.",
    DEVICE_SIMULATOR_MISSING:
      "This simulator no longer exists on its Mac. It was probably deleted in Xcode.",
    DEVICE_SIMULATOR_RUNTIME_MISSING:
      "The iOS version this simulator runs on is no longer installed on its Mac. Install it again in Xcode › Settings › Components.",
    DEVICE_APP_INVALID:
      "This is not an app the simulator can install. Use one .app folder, a .zip with a single .app inside, or an .ipa built for the simulator.",
    DEVICE_APP_WRONG_PLATFORM:
      "This app was built for iPhones, not for the simulator. Build it for the iOS Simulator and install that build.",
    DEVICE_APP_NOT_INSTALLED: "This app is not installed on the device.",
    DEVICE_CONTAINER_PATH_INVALID:
      "That path does not lie inside the app's data container, passes a link or names no file there.",
    DEVICE_FOLDER_TOO_MANY_FILES: "That folder has more files than one transfer takes.",
    DEVICE_KEY_NOT_SUPPORTED:
      "An iOS Simulator has no such key. It has home, power, enter, tab and delete; for back, swipe from the left edge.",
    DEVICE_COMPUTER_REQUIRED:
      "Choose the Mac the simulator is created on: more than one paired Mac can run iOS Simulators, or the one named is not paired.",
    DEVICE_SIMULATOR_DRIVER_NOT_READY:
      "The Mac is still setting up WebDriverAgent, which reads and operates the simulator's screen. Try again in a moment; its entry under Computers says if it failed.",
    DEVICE_SIMULATOR_DRIVER_IN_USE:
      "Another WebDriverAgent runs on this simulator, for example your Appium. Stop it, or use another simulator.",
    DEVICE_SIMULATOR_DRIVER_FAILED:
      "WebDriverAgent on the Mac could not do this on the simulator's screen. Look at the screen and try again.",
    DEVICE_BRIDGE_IOS_UNAVAILABLE:
      "This Mac cannot run iOS Simulators right now. Its entry under Computers says why.",
    DEVICE_BRIDGE_VERB_REFUSED:
      "The computer refused this request because a value in it is not allowed. Check the name, path or address and try again.",
    DEVICE_BRIDGE_BUSY:
      "The computer is busy with another installation or too many open requests. Try again in a moment.",
    DEVICE_BRIDGE_BLOB_MISSING:
      "The file to install or copy did not reach the computer in full. Try again.",
    DEVICE_BRIDGE_DISK_FULL:
      "The computer has too little free disk space for this app. Free some space on it and try again.",
    DEVICE_PHONE_AMBIGUOUS:
      "Another phone on this computer reports the same serial number, so AgentPier cannot tell them apart. Connect only one of them.",
    DEVICE_BRIDGE_PHONE_UNIDENTIFIED:
      "This phone reports no usable serial number, or another phone on the computer reports the same one, so it cannot be added. Connect only one such phone, or use another phone.",
    DEVICE_BRIDGE_PHONE_ADDED: "This phone is already added as a device.",
    DEVICE_BRIDGE_SIMULATOR_ADDED: "This simulator is already added as a device.",
    DEVICE_BRIDGE_SIMULATOR_NOT_FOUND:
      "The Mac does not list this simulator right now. It may have been deleted there; refresh the list and try again.",
    DEVICE_BRIDGE_IPHONE_NOT_FOUND:
      "The Mac does not see this iPhone right now. Plug it in, unlock it, then try again.",
    DEVICE_BRIDGE_IPHONE_ADDED: "This iPhone is already added as a device.",
    DEVICE_BRIDGE_IPHONE_NOT_READY:
      "This iPhone is not ready yet. Its entry under Computers names the step that is missing.",
    DEVICE_BRIDGE_IPHONE_UNAVAILABLE:
      "This Mac cannot serve iPhones right now. Its entry under Computers says why.",
    DEVICE_IPHONE_DISCONNECTED:
      "The Mac does not see this iPhone right now. Check the cable, or whether the iPhone is on the Mac's network.",
    DEVICE_IPHONE_UNPAIRED:
      "This iPhone no longer trusts the Mac. Unlock the iPhone, connect it and tap Trust on it.",
    DEVICE_IPHONE_DEVELOPER_MODE_OFF:
      "Developer Mode is off on this iPhone. Turn it on under Settings › Privacy & Security › Developer Mode, then restart the iPhone.",
    DEVICE_IPHONE_NEEDS_SIGNING:
      "The Mac has no paid Apple developer team to sign for this iPhone. Choose your team on the Mac's entry under Computers.",
    DEVICE_IPHONE_PREPARING:
      "The Mac is preparing this iPhone for development. Wait a moment and keep it unlocked.",
    DEVICE_IPHONE_OS_TOO_OLD: "This iPhone needs iOS 17 or later.",
    DEVICE_APP_NOT_SIGNED_FOR_DEVICE:
      "This app is not signed for this iPhone. Build it for iPhone (iphoneos) and sign it with a development or ad hoc profile that includes this iPhone; AgentPier does not sign apps.",
    DEVICE_APP_CONTAINER_UNAVAILABLE:
      "The iPhone opens the files of development-signed apps only, not of App Store apps.",
    DEVICE_IPHONE_DRIVER_NOT_READY:
      "The Mac is still building or starting WebDriverAgent, which reads and operates the iPhone's screen. Keep the iPhone unlocked: the first start may ask you to trust the developer (Settings › General › VPN & Device Management) or to turn on Settings › Developer › Enable UI Automation. Try again in a moment. Links to websites still open in Safari.",
    DEVICE_IPHONE_DRIVER_IN_USE:
      "Another WebDriverAgent runs on this iPhone, for example your Appium or Xcode tests. Stop it, then try again.",
    DEVICE_IPHONE_DRIVER_FAILED:
      "WebDriverAgent could not do this on the iPhone's screen. Look at the screen and try again.",
    DEVICE_IPHONE_SCREEN_NEEDS_USB:
      "The iPhone's screen can be read and operated only while it is connected to the Mac by cable. Apps, files and logs work over the network too.",
    DEVICE_IPHONE_FAILED:
      "Xcode's device tool (devicectl) reported an error for this iPhone. Try again; if it keeps failing, look at the iPhone in Xcode › Window › Devices and Simulators on that Mac.",
    DEVICE_BRIDGE_UNPAIRED:
      "The computer this phone was connected to was unpaired, so the phone is no longer a device here.",
    DEVICE_NOT_SUPPORTED:
      "A phone, or a simulator that AgentPier did not create, cannot be created, reset or deleted here. Remove it to forget it; the phone or the simulator itself stays as it is.",
    DEVICE_LIMIT_TOTAL:
      "The limit of devices in total is reached. Delete a device or raise the limit.",
    DEVICE_LIMIT_RUNNING:
      "The limit of devices running at once is reached and every running device is in use. Stop a device or raise the limit.",
    DEVICE_UNAVAILABLE:
      "Android devices are not available right now. Check the installation under Devices.",
    DEVICE_IMAGE_MISSING:
      "The system image this needs is not installed. Update the installation under Devices, then try again.",
    DEVICE_DISK_SPACE:
      "There is too little free disk space for another device. Free up space or delete a device.",
    DEVICE_BUSY: "The device is busy with another operation. Try again in a moment.",
    DEVICE_STOP_FAILED:
      "The device did not stop. Stop it again; if it stays, restart AgentPier, which ends what is left of it.",
    DEVICE_ADB_FAILED:
      "AgentPier could not reach the device through adb. Stop the device and start it again.",
    DEVICE_ADB_PORT_IN_USE:
      "AgentPier's adb port (47600 on this computer) is used by another program, for example a second AgentPier. Close that program, then start the device again.",
    DEVICE_ADB_TIMEOUT:
      "The device did not answer in time. Stop the device and start it again.",
    DEVICE_ADB_CANCELLED: "The call to the device was cancelled.",
    DEVICE_BOOT_TIMEOUT:
      "The device did not finish booting within 3 minutes. Start it again; if it keeps failing, reset it.",
    DEVICE_EXITED:
      "The emulator ended unexpectedly. Start the device again; if it keeps failing, reset it.",
    DEVICE_PORTS_BUSY:
      "AgentPier's ports for devices (47600 to 47621 on this computer) are in use by another program. Close that program, then start the device again.",
    DEVICE_START_FAILED:
      "The device could not be started. Start it again; if it keeps failing, restart AgentPier.",
    DEVICE_START_CANCELLED: "The start was cancelled.",
    DEVICE_FORBIDDEN: "This device may not be used or changed from here.",
    DEVICE_HELD: "You are holding this device, so nothing else can use it right now.",
    DEVICE_NOT_RUNNING: "The device is not running. Start it first.",
    DEVICE_NOT_HOLDER:
      "You are not in control of this device. Take it over first to operate it.",
    DEVICE_LEASE_HELD:
      "You already control this device in another browser or on another device of yours.",
    DEVICE_INPUT_DROPPED:
      "The device could not keep up, so this input was not sent. Try again in a moment.",
    DEVICE_CREATE_FORBIDDEN:
      "This session may not create devices. Allow it under the session's devices.",
    DEVICE_SESSION_INELIGIBLE:
      "Devices can be given to your own running coding sessions only, not to sign-in, pipeline or imported sessions or to sessions of a restricted user's agent.",
    DEVICE_AGENT_INELIGIBLE:
      "Devices can be given to your own agents only, not to an archived agent, an agent of restricted users or an agent with its own Telegram bot for other people.",
    DEVICE_RUN_FORBIDDEN:
      "The agent gets no device in this run, because it works on content that is not your own or its origin is unknown.",
    DEVICE_OWNER_TURN_REQUIRED:
      "An agent creates, resets and deletes devices only in a turn you started with a message of your own.",
    DEVICE_PULL_READONLY:
      "This run may not change files in the agent's workspace, so no file was copied from the device.",
    DEVICE_PASS_INVALID:
      "An agent can pass on to a team member only devices it has itself.",
    DEVICE_ASSIGNMENT_INVALID:
      "This assignment is not valid. A device in it may no longer exist; reload and try again.",
    DEVICE_INPUT_INVALID: "The call to the device had a missing or malformed argument.",
    DEVICE_TEXT_UNSUPPORTED:
      "This text cannot be typed: it contains control characters other than a line break or a tab.",
    DEVICE_TEXT_COMPONENT_MISSING:
      "Text beyond plain ASCII (umlauts, accents, emoji, line breaks) needs the scrcpy server, which is not installed yet. Update the Android components under Devices. Plain ASCII can be typed meanwhile.",
    DEVICE_TEXT_TOO_LONG:
      "This text is too long to type at once. Send it in parts. On an Android device without the scrcpy server, at most 2,000 characters of plain ASCII are typed at once; update the Android components under Devices.",
    DEVICE_TEXT_UNCERTAIN:
      "The device did not confirm the text. It may have arrived in full, in part or not at all: look at the screen before you send it again.",
    DEVICE_HELPER_FAILED:
      "The helper on the device (the scrcpy server) did not start or stopped. Try again; if it keeps failing, stop the device and start it again.",
    DEVICE_HELPER_TIMEOUT:
      "The helper on the device (the scrcpy server) did not answer in time. Try again.",
    DEVICE_ELEMENT_STALE:
      "The element number came from an overview of the screen that is no longer current.",
    DEVICE_PATH_OUTSIDE:
      "The file lies outside the working folder of the session, so it was not read or written.",
    DEVICE_PULL_SANDBOXED:
      "A sandboxed session cannot copy files from a device into its working folder, because its sandbox may allow it to read there only.",
    DEVICE_FILE_NOT_FOUND: "There is no regular file at that path.",
    DEVICE_FILE_TOO_LARGE:
      "The file is too large: up to 200 MB go to a device and up to 50 MB come from it.",
    DEVICE_TRANSFER_UNAVAILABLE:
      "AgentPier could not prepare the file transfer because it cannot write to its devices folder. Check the owner and permissions of the data folder.",
    DEVICE_COMMAND_FAILED: "The device refused the action.",
    DEVICE_SCREEN_UNAVAILABLE:
      "The device did not deliver its screen. Try again in a moment.",
    DEVICE_CALL_TIMEOUT:
      "The call to the device took too long and was ended. A device that was still starting goes on booting.",
    DEVICE_SOURCE:
      "This device was created by a newer AgentPier version and cannot run here.",
    DEVICES_SETTINGS_INVALID:
      "Enter 1 to 20 devices in total and 1 to 5 running at once.",
    DEVICES_TERMS_REQUIRED: "Accept Google's terms to install the components.",
    DEVICES_PLATFORM_UNSUPPORTED:
      "Google's Android Emulator runs on macOS with Apple silicon and on Linux x64 only, so this computer cannot run Android devices.",
    DEVICES_KVM_MISSING:
      "This computer has no /dev/kvm. The emulator needs hardware virtualization: turn it on in the firmware, or turn on nested virtualization if this is a virtual machine.",
    DEVICES_KVM_DENIED:
      "AgentPier may not open /dev/kvm. Add the Linux account AgentPier runs as to the kvm group (sudo usermod -aG kvm <name>), sign that account in again, and restart AgentPier.",
    DEVICES_NOT_INSTALLED: "The Android components are not installed.",
    DEVICES_OPERATION_RUNNING:
      "The Android components are being installed, updated or removed. Wait until that is done.",
    DEVICES_IN_USE: "A device is starting, running or stopping. Stop every device first.",
    DEVICES_SHUTTING_DOWN: "AgentPier is stopping. Try again after it has started.",
    DEVICES_DOWNLOAD_FAILED:
      "The download from Google failed. Check the internet connection and try again; the download continues where it stopped.",
    DEVICES_DOWNLOAD_STALLED:
      "The download from Google stopped making progress. Try again; it continues where it stopped.",
    DEVICES_DOWNLOAD_CANCELLED: "The installation was cancelled.",
    DEVICES_CHECKSUM_MISMATCH:
      "A downloaded file did not match its expected checksum and was discarded. Try again.",
    DEVICES_ARCHIVE_INVALID:
      "A downloaded archive could not be unpacked as expected. Try again.",
    DEVICES_DISK_SPACE:
      "There is too little free disk space for the Android components. Free up space, then try again.",
    DEVICES_SDK_UNUSABLE:
      "The downloaded emulator does not start on this computer. On Linux it needs the libraries libX11 and libX11-xcb (Debian and Ubuntu: sudo apt-get install libx11-6 libx11-xcb1). Then try again.",
    DEVICES_INSTALL_FAILED:
      "The installation or removal failed. Try again; if it keeps failing, check the free disk space and the server log.",
    DEVICES_INTERRUPTED:
      "AgentPier stopped during the installation. Try again; the download continues where it stopped.",
  },
  sdkMissingLibraries: (libraries) =>
    `The downloaded emulator does not start on this computer because these system libraries are missing: ${libraries}. Install the packages that provide them (on Debian and Ubuntu, libx11-6 provides libX11.so.6 and libx11-xcb1 provides libX11-xcb.so.1), then try again.`,
  unknownCode: (code) => `Something went wrong (${code}).`,
  iphoneDriverStarting:
    "The Mac is starting WebDriverAgent, which reads and operates the iPhone's screen. At its first start (and after it is reinstalled) the iPhone may be asking for its passcode to allow UI automation: enter it on the iPhone. Then try again in a moment.",
  // The Android devices of one coding session: the session's dialog and the
  // new-session dialog's choice.
  access: {
    title: "Android devices",
    summary: "Choose the Android devices this session may use.",
    hint: "The session operates an assigned device with its device tools: it starts and stops it, sees and taps its screen, installs apps and runs commands on it. A device reaches the network and the local services of this computer, so assigning one is an act of trust like assigning a shell.",
    scope:
      "Assignments stay while the session exists, also through a stop and a reload. A device the session created is its own: it may always use, reset and delete it.",
    grantType: "Android device",
    listLabel: "Android devices",
    empty: "No devices yet. Create one under Devices.",
    busy: "Saving …",
    saved: "Saved.",
    own: "created by this session",
    phone: "a real phone: use only",
    simulator: "a simulator AgentPier found: use only",
    permissions: "Permissions",
    manage: (name) => `Reset and delete “${name}”`,
    create: "Create devices",
    createSub:
      "Devices the session creates are its own and count towards the limit of devices in total.",
    tools: {
      ready: "Has the device tools",
      missing:
        "This session runs without AgentPier tools. The assignment is saved, but the session gets the device tools only after a reload with AgentPier tools; a session started without them needs a new session.",
    },
    launch: {
      hint: "The session may operate the devices you add with its device tools. Change this later under Android devices in the session.",
      summary: (count) =>
        `${count} ${count === 1 ? "Android device" : "Android devices"}`,
      summaryCreate: "may create devices",
      toolsOff:
        "Without AgentPier tools the session gets no device tools. Turn on AgentPier tools above.",
    },
  },
  // The Android devices of one agent: the group in the agent's Access tab.
  agent: {
    hint: "The agent operates an assigned device with its tool agentpier_device: it starts and stops it, sees and taps its screen, installs apps and runs commands on it. A device reaches the network and the local services of this computer, so assigning one is an act of trust like assigning a shell.",
    allowed: (count) => `Allowed for this agent · ${count}`,
    own: "created by this agent",
    createSub:
      "Devices the agent creates are its own and count towards the limit of devices in total.",
    runs: "The agent uses its devices in every run, also in routines and hooks. It creates, resets and deletes devices only in a turn you started with a message of your own. A run on other people's content, such as a forwarded message, gets no device.",
    member:
      "Its lead agent can also pass a device on to this member for a task. The member uses that device while it works on the task and never resets or deletes it.",
    passed: "Passed on for a task",
    passedSub: "Passed on by the lead agent for a task that is open now. Use only.",
    kept: "What you assigned stays saved and counts again once this no longer applies.",
    manage: "Manage Android devices",
    saveLabel: "Save devices",
  },
  // The agents' grants on the Devices page: each device's Access block and "Agents
  // may create devices". The same grants as an agent's Access tab.
  grants: {
    createGroup: "Agents may create devices",
    createHint:
      "An agent you add here may create its own Android devices with its tool agentpier_device. The same switch is Create devices on the agent's Access tab.",
    createSub:
      "A device an agent creates is its own: it may use, reset and delete it. It counts towards the limit of devices in total. An agent creates devices only in a turn you started with a message of your own.",
    agentCount: (count) => `${count} ${count === 1 ? "agent" : "agents"}`,
    agentType: "agent",
    agentList: "Agents",
    noAgents:
      "No agent can be given devices yet. Your own agents are listed here; agents of restricted users, archived agents and agents with their own Telegram bot for other people are not.",
    access: "Access",
    allowed: (count) => `Agents with access · ${count}`,
    own: "created this device",
    manage: (name) => `${name} may reset and delete`,
    save: "Save access",
    step: "Agents' access",
  },
  viewer: {
    open: "Open",
    openNamed: (name) => `Open the live view of ${name}`,
    subtitle: "Live view",
    searchEntry: (name) => `Live view of ${name}`,
    statuses: {
      connecting: "Connecting …",
      live: "Live",
      starting: "Starting",
      stopping: "Stopping",
      stopped: "Not running",
      failed: "Failed",
      busy: "Being reset or deleted",
      gone: "Deleted",
    },
    links: {
      waiting: "The connection to the device's view was lost. Connecting again …",
      full: "Eight views show this device already, which is the most it takes. Close one of them; this view tries again every ten seconds.",
      ENDED: "Your login has ended. Sign in again to see this device.",
      PROTOCOL:
        "AgentPier did not understand what this view sent and closed the connection. Reload the page; after an update the page may be older than AgentPier.",
      NOT_CONNECTED:
        "There is no connection to the device's view right now, so nothing was sent. Try again in a moment.",
    },
    stopped: "The device is not running. Start it to see its screen.",
    starting: "The device is starting. Its screen shows as soon as it is up.",
    stopping: "The device is stopping.",
    busy: "The device is being reset or deleted. Its screen returns when that is done.",
    gone: "This device was deleted.",
    phoneOffline: "The computer of this phone is not connected.",
    phoneLocked:
      "While the phone is locked, agents cannot tap, swipe or type on it. Unlock it here or on the phone.",
    takeoverOffline: "Takeover ended: the computer disconnected.",
    simulator: {
      stopped: "The simulator is shut down. Start it to see its screen.",
      starting: "The simulator is booting. Its screen shows as soon as it is up.",
      stopping: "The simulator is shutting down.",
      offline: "The Mac of this simulator is not connected.",
      takeoverOffline: "Takeover ended: the Mac disconnected.",
      start: "Start simulator",
      driverPreparing:
        "The Mac is still setting up WebDriverAgent, which streams the simulator's screen and takes your input. Until then this view shows screenshots, a few a second, and taps, keys and typing are refused.",
      driverFailed:
        "WebDriverAgent could not stream the simulator's screen, so this view shows screenshots, a few a second. It tries again by itself; the Mac's entry under Computers says if something is wrong.",
      driverInUse:
        "Another WebDriverAgent runs on this simulator, for example your Appium, so this view shows screenshots, a few a second, and refuses taps, keys and typing. Stop it there; the view tries again by itself.",
      lock: "Lock",
      textHint:
        "Goes to the field that is focused on the simulator, typed as it is, umlauts and emoji included.",
    },
    iphone: {
      macOffline: "The Mac of this iPhone is not connected.",
      unavailable: "The iPhone cannot be used right now.",
      takeoverOffline: "Takeover ended: the iPhone or its Mac went away.",
      textHint:
        "Goes to the field that is focused on the iPhone, typed as it is, umlauts and emoji included.",
      driverStarting:
        "The Mac is building or starting WebDriverAgent, which streams the iPhone's screen and takes your input. Its screen shows as soon as it runs; the first start may take a few minutes. At that first start (and after it is reinstalled) the iPhone asks for its passcode to allow UI automation: enter it on the iPhone.",
      driverLocked:
        "The iPhone is locked. Unlock it on the phone: AgentPier cannot enter its passcode. If it asked for its passcode at the UI driver's first start, enter it there. Its screen shows as soon as it is unlocked.",
      driverTrust:
        "Trust the developer on the iPhone: Settings › General › VPN & Device Management. The view tries again by itself.",
      driverAutomation:
        "Unlock the iPhone, enter the passcode if it asks, and check that Settings › Developer › Enable UI Automation is on. The view tries again by itself.",
      driverNeedsUsb:
        "The iPhone's screen can be shown only while it is connected to the Mac by cable. Plug it in; apps, files and logs work over the network too.",
      driverInUse:
        "Another WebDriverAgent runs on this iPhone, for example your Appium or Xcode tests, so its screen cannot be shown. Stop it; the view tries again by itself.",
      driverFailed:
        "WebDriverAgent could not stream the iPhone's screen. The view tries again by itself; the Mac's entry under Computers says if something is wrong.",
    },
    backToList: "Back to the device list",
    noPicture: "Waiting for the first picture of the screen …",
    start: "Start device",
    startPending: "Starting …",
    screenAlt: (name) => `Screen of ${name}`,
    takeOver: "Take over",
    takeOverNamed: (name) => `Take over ${name}`,
    takeOverHere: "Take over here",
    handBack: "Hand back",
    extend: "Extend",
    watching:
      "You are watching. Take over to operate the device yourself; agents and sessions wait meanwhile.",
    takeoverWaits: "Start the device first. You can take it over once it runs.",
    controlMine: (clock) =>
      `You control this device; agents and sessions wait. Without input it returns to them in ${clock}.`,
    controlWarning: (clock) =>
      `Your control ends in ${clock}. Extend it or operate the device to keep it.`,
    controlOther:
      "Another of your logins controls this device. Take over here to move control to this view.",
    recentUsers: (names) => `Recently used by ${names}.`,
    gestures:
      "Tap the picture, press and hold for a long press, or drag to swipe. Each gesture is sent when you lift.",
    gesturesLive:
      "Tap, press and hold, or drag on the screen: the device follows your pointer while you move it.",
    keysLabel: "Device keys",
    keys: {
      back: "Back",
      home: "Home",
      app_switch: "App switch",
      enter: "Enter",
      delete: "Delete",
      power: "Power",
      volume_up: "Volume up",
      volume_down: "Volume down",
    },
    textLabel: "Text to type on the device",
    textPlaceholder: "Type text, then press Enter",
    textSend: "Send",
    textHint:
      "Goes to the field that is focused on the device. Longer text and text beyond plain ASCII (umlauts, emoji) is pasted through the device's clipboard; a field that blocks pasting stays empty.",
    requests: {
      label: "Takeover requests",
      agent: (name) => `Agent ${name} asks you to take this device over.`,
      session: (name) => `Session ${name} asks you to take this device over.`,
      reason: (reason) => `Reason: ${reason}`,
      dismiss: "Dismiss",
      dismissNamed: (name) => `Dismiss the takeover requests for ${name}`,
    },
    strip: {
      label: "Android devices in use",
      inUse: "In use here",
      asks: "Asks you to take over",
      held: "You control it",
    },
  },
  search: {
    pairComputer: "Pair a computer",
    addPhone: "Add phone",
    newDevice: "New device",
    sessionDevices: "Android devices",
    addSimulator: "Add simulator",
    newSimulator: "New simulator",
    simulatorApps: "Simulator apps",
    addIphone: "Add iPhone",
    appleTeam: "Apple team",
    foundIphones: "Found iPhones",
  },
};
