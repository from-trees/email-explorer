# Spectrum TLS probe

This Worker terminates implicit TLS on a raw TCP stream and sends an encrypted IMAP BYE. It has no mailbox binding and accepts no credentials. Its intended Spectrum endpoint is `ee.from-trees.com:993`.

## Local runtime

Run these commands from this directory using Node.js 22 or later and OpenSSL.

```sh
npm ci
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj /CN=ee.from-trees.com -addext subjectAltName=DNS:ee.from-trees.com \
  -keyout test.key -out test.crt
node --input-type=module -e '
import { readFileSync } from "node:fs";
for (const [name, path] of [["IMAP_TLS_KEY", "test.key"], ["IMAP_TLS_CERT", "test.crt"]]) {
  console.log(name + "=" + JSON.stringify(readFileSync(path, "utf8")));
}' > .dev.vars
npm run dev
```

In a second shell, test both protocol versions against the Worker.

```sh
for version in -tls1_2 -tls1_3; do
  openssl s_client "$version" -connect 127.0.0.1:18993 \
    -servername ee.from-trees.com -verify_hostname ee.from-trees.com \
    -CAfile test.crt -verify_return_error -quiet -ign_eof < /dev/null
done
```

Each connection should return `* BYE Email Explorer TLS probe` after successful certificate verification.

## Public Spectrum check

The DNS zone needs Pro or Business with a free Worker-origin TCP slot, or Spectrum Enterprise. Provision a publicly trusted certificate for the hostname. Store the PEM key and full chain in the Worker secrets `IMAP_TLS_KEY` and `IMAP_TLS_CERT`. Deploy the probe and route `tcp/993` to its Worker tag with Spectrum TLS termination disabled so the handshake reaches the Worker. Repeat the checks against `ee.from-trees.com:993` using the client's normal trust store. The probe's `connect` configuration controls the local listener only.

[Cloudflare Spectrum Worker setup](https://developers.cloudflare.com/spectrum/how-to/route-tcp-traffic-to-a-worker/)
