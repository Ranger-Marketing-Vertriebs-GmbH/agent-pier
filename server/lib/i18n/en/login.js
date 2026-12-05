export const loginMessages = Object.freeze({
  failed: "Could not check sign-in.",
  required: "Please sign in.",
  exists: "The owner account has already been created. Please sign in.",
  invalid: "Username or password is incorrect.",
  username: "Enter a username with 1 to 100 characters.",
  usernameTaken: "This username is already taken. Choose another one.",
  password: "The password must be 12 to 1024 characters long.",
  throttled: "Too many sign-in attempts. Please wait a minute.",
  setupLocalOnly:
    "The owner is set up on the AgentPier computer itself or through their own Tailscale account.",
  setupCodeInvalid:
    "The setup code is not correct. You find it on the AgentPier computer: in the start log or with agentpier setup-code (in a source checkout npm run setup-code).",
});
