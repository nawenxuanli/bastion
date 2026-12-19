// Self-installing updates without an Apple Developer ID. Each GitHub release carries Bastion-mac.zip and
// Bastion-mac.zip.sig, an Ed25519 signature of the zip made with the release key (build/release.js). Bastion installs a
// zip only if that signature checks out against update-key.pem, which ships inside the app. So someone who swaps the
// zip on GitHub, or on the way, can't get their app installed.
const crypto = require('crypto');

const ZIP = 'Bastion-mac.zip';

// The zip and signature download addresses in a GitHub "latest release" answer, or null when either is missing.
function releaseAssets(release) {
  const url = (name) => (release?.assets || []).find((a) => a.name === name)?.browser_download_url;
  const zip = url(ZIP), sig = url(`${ZIP}.sig`);
  return zip && sig ? { zip, sig } : null;
}

// Is sigText (base64) a valid signature of zip (a Buffer) by the key in publicKeyPem?
function verifyZip(zip, sigText, publicKeyPem) {
  try {
    return crypto.verify(null, zip, crypto.createPublicKey(publicKeyPem), Buffer.from(String(sigText).trim(), 'base64'));
  } catch {
    return false; // not a key, or not a signature
  }
}

// The shell script that swaps the app once Bastion has quit: the old app goes to the Trash (so it can be put back),
// the new one takes its place, and Bastion opens again with the options it had. If the move fails, the old app comes back.
const swapScript = `
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
OLD="$HOME/.Trash/Bastion-$OLDVER-$(date +%s).app"
if mv "$APP" "$OLD"; then
  mv "$NEW" "$APP" || mv "$OLD" "$APP"
fi
rm -rf "$WORK"
if [ $# -gt 0 ]; then open -n "$APP" --args "$@"; else open "$APP"; fi # the same options as before, like --profile=
`;

module.exports = { ZIP, releaseAssets, verifyZip, swapScript };
