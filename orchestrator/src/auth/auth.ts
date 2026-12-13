import { createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { jwtVerify, SignJWT } from "jose";
import type { Store } from "../db/store.js";

export interface AuthOptions {
  store: Store;
  rpId: string;
  rpName: string;
  origins: string[];
  sessionSecret?: string;
  sessionTtlSeconds: number;
  enrollmentCode?: string;
  devAuthToken?: string;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 401,
  ) {
    super(message);
  }
}

const CHALLENGE_TTL_MS = 5 * 60_000;
const OWNER_USER_ID = new TextEncoder().encode("eximia-owner");

/**
 * Autenticación del teléfono:
 *  1. Passkey (WebAuthn, vía Credential Manager en Android) → token de sesión firmado.
 *  2. En el mismo login el teléfono registra la llave pública de su Keystore,
 *     que luego firma las confirmaciones con biometría.
 * Un solo dueño: el primer registro exige ENROLLMENT_CODE.
 */
export class AuthService {
  private readonly secret: Uint8Array;

  constructor(private readonly opts: AuthOptions) {
    // Sin SESSION_SECRET (solo desarrollo) se usa uno aleatorio por proceso.
    this.secret = new TextEncoder().encode(opts.sessionSecret ?? randomBytes(32).toString("hex"));
  }

  // ---- Registro de passkey ----

  async registrationOptions(enrollmentCode: string | undefined, bearer: string | undefined) {
    const existing = await this.opts.store.listPasskeys();
    // La primera passkey exige el código de enrolamiento; las siguientes, una sesión válida.
    if (existing.length === 0) {
      if (!this.opts.enrollmentCode || !safeEqual(enrollmentCode ?? "", this.opts.enrollmentCode)) {
        throw new AuthError("Código de enrolamiento inválido", 403);
      }
    } else {
      await this.verifySessionToken(bearer);
    }
    const options = await generateRegistrationOptions({
      rpName: this.opts.rpName,
      rpID: this.opts.rpId,
      userName: "dueño",
      userDisplayName: "Dueño de EXIMIA",
      userID: OWNER_USER_ID,
      attestationType: "none",
      excludeCredentials: existing.map((c) => ({
        id: c.id,
        transports: c.transports as AuthenticatorTransport[] | undefined,
      })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    const flowId = await this.putChallenge(options.challenge);
    return { flowId, options };
  }

  async verifyRegistration(flowId: string, response: RegistrationResponseJSON) {
    const expectedChallenge = await this.takeChallenge(flowId);
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.opts.origins,
      expectedRPID: this.opts.rpId,
      requireUserVerification: true,
    });
    if (!result.verified) throw new AuthError("No se pudo verificar la passkey");
    const { credential } = result.registrationInfo;
    await this.opts.store.savePasskey({
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports,
      createdAt: new Date(),
    });
    return { registered: true };
  }

  // ---- Login con passkey ----

  async loginOptions() {
    const creds = await this.opts.store.listPasskeys();
    if (creds.length === 0) throw new AuthError("No hay passkeys registradas", 404);
    const options = await generateAuthenticationOptions({
      rpID: this.opts.rpId,
      userVerification: "required",
      allowCredentials: creds.map((c) => ({
        id: c.id,
        transports: c.transports as AuthenticatorTransport[] | undefined,
      })),
    });
    return { flowId: await this.putChallenge(options.challenge), options };
  }

  async verifyLogin(
    flowId: string,
    response: AuthenticationResponseJSON,
    device?: { publicKeySpki: string; deviceName: string },
  ) {
    const expectedChallenge = await this.takeChallenge(flowId);
    const cred = (await this.opts.store.listPasskeys()).find((c) => c.id === response.id);
    if (!cred) throw new AuthError("Passkey desconocida");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.opts.origins,
      expectedRPID: this.opts.rpId,
      credential: {
        id: cred.id,
        publicKey: cred.publicKey,
        counter: cred.counter,
        transports: cred.transports,
      },
      requireUserVerification: true,
    });
    if (!result.verified) throw new AuthError("No se pudo verificar la passkey");
    await this.opts.store.updatePasskeyCounter(cred.id, result.authenticationInfo.newCounter);

    if (device) {
      assertEcPublicKey(device.publicKeySpki);
      await this.opts.store.saveDeviceKey(device);
    }
    return this.issueSessionToken();
  }

  // ---- Tokens de sesión ----

  async issueSessionToken() {
    const token = await new SignJWT({ scope: "assistant" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("owner")
      .setIssuedAt()
      .setExpirationTime(`${this.opts.sessionTtlSeconds}s`)
      .sign(this.secret);
    return { token, expiresIn: this.opts.sessionTtlSeconds };
  }

  /** Valida un `Authorization: Bearer …`. Lanza AuthError si no sirve. */
  async verifySessionToken(bearer: string | undefined): Promise<void> {
    if (!bearer) throw new AuthError("Falta el token");
    if (this.opts.devAuthToken && safeEqual(bearer, this.opts.devAuthToken)) return;
    try {
      const { payload } = await jwtVerify(bearer, this.secret, { algorithms: ["HS256"] });
      if (payload.sub !== "owner") throw new Error("sub");
    } catch {
      throw new AuthError("Token inválido o vencido");
    }
  }

  /**
   * Verifica la firma de una confirmación con biometría. La llave del Keystore
   * solo firma después de huella o cara (setUserAuthenticationRequired), así que
   * una firma válida prueba que hubo biometría en el dispositivo registrado.
   */
  async verifyBiometricSignature(confirmId: string, signatureB64: string): Promise<boolean> {
    const device = await this.opts.store.getDeviceKey();
    if (!device) return false;
    try {
      const key = createPublicKey({ key: Buffer.from(device.publicKeySpki, "base64"), format: "der", type: "spki" });
      return cryptoVerify("sha256", Buffer.from(`confirm:${confirmId}`), key, Buffer.from(signatureB64, "base64"));
    } catch {
      return false;
    }
  }

  private async putChallenge(challenge: string): Promise<string> {
    const flowId = randomBytes(16).toString("base64url");
    await this.opts.store.putChallenge(flowId, challenge, new Date(Date.now() + CHALLENGE_TTL_MS));
    return flowId;
  }

  private async takeChallenge(flowId: string): Promise<string> {
    const challenge = await this.opts.store.takeChallenge(flowId);
    if (!challenge) throw new AuthError("El desafío venció; vuelve a intentar");
    return challenge;
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function assertEcPublicKey(spkiB64: string) {
  try {
    const key = createPublicKey({ key: Buffer.from(spkiB64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec") throw new Error();
  } catch {
    throw new AuthError("Llave del dispositivo inválida", 400);
  }
}
