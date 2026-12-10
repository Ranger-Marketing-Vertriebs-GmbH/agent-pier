import { doorLine } from "../ssh/ssh-relay-door-wire.js";
import { sftpProblem } from "./sftp-errors.js";

/**
 * The `openSftp` connection (sftp-client.js) for a session's `sftp_*` tools from the
 * server's `sftp_connection` answer (ssh-management-session.js). A key host signs in
 * with an agent whose every signature the server makes (`sign`); a password in the
 * vault goes through the server's relay door, which reads the capability line first
 * and joins the vault's relay; only a password still in a file comes as the password
 * itself. Nothing here reads the store or the vault.
 */
export function sessionSftpConnection(answer, { manage, capability, accessId }) {
  const { host, port, username, hostKey } = answer;
  const base = { host, port, username, hostKey };
  if (answer.auth === "sign")
    return {
      ...base,
      agent: {
        publicKey: answer.publicKey,
        sign: async (data, flags) =>
          Buffer.from(
            (await manage("sign", { accessId, data: data.toString("base64"), flags }))
              .signature,
            "base64",
          ),
      },
    };
  if (answer.auth === "door") {
    const { socket, hostKey: relayHostKey } = answer.door;
    return {
      ...base,
      relay: {
        login: answer.login,
        info: async () => ({
          socket,
          hostKey: relayHostKey,
          preamble: doorLine(capability, accessId),
        }),
      },
    };
  }
  if (answer.auth === "password") return { ...base, password: answer.password };
  throw sftpProblem("SFTP_FAILED");
}
