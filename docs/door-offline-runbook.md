# When a door goes offline

A door is "offline" in the CRM when three events polls in a row (about 15 minutes) cannot reach it.
IT gets one email when that happens and one when the door is back. The Admin → COSEC Devices card and
the space's Access tab show "Offline since …".

## What still works with the door offline
- Anyone already enrolled (fingerprint or card) can open it. The device decides access itself.
- The door keeps its own event log. The CRM collects it once the door is reachable again
  (position is kept per device), so entry history fills in afterwards.

## What waits until the door is back
- New enrollments, access changes, revokes, the remote open-door action.
- Blocks, unblocks and revocations (contract end, member removed, staff deactivated) are saved and
  retried automatically every 5 minutes until the door answers. Until then the door still lets the person in.
- New staff enrollments are retried the same way. Fingerprint and card capture need the door online and the person at it.

## Likely causes, in order
1. Site internet or router down. The device port forward can also be lost when the router restarts.
2. The site's public IP changed. A 4G/5G backup link has a carrier address, so the CRM cannot reach the door over it.
3. The device lost power or its network cable.

## Checks at the site
1. Open `http://<device local IP>` from a computer on the office network. If it loads, the device is fine.
2. Confirm the router still forwards the external port to the device.
3. From outside, `Test Connection` on the device card in the CRM.

## Urgent changes while the door is offline
- **Let someone in:** use the door's local web page from the office network, or an enrolled spare admin card.
- **Remove someone's access now:** use the device's local web page (Users) from the office network. Then block the same
  person in the CRM so the CRM matches once the door is back.
