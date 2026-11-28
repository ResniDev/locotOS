import { networkInterfaces } from "node:os";
import QRCode from "qrcode";
import { role } from "../shared/contract.js";

export function selectLanIp(override = process.env.LOCOTOS_LAN_IP) {
  const interfaces = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter(address => !address.internal && address.family === "IPv4" && !address.address.startsWith("169.254."))
      .map(({ address }) => ({ name, address })),
  );
  if (override) {
    if (!interfaces.some(({ address }) => address === override)) {
      throw new Error(`LOCOTOS_LAN_IP ${override} is not assigned to a usable IPv4 interface on this computer.`);
    }
    return override;
  }

  // Prefer Wi-Fi for the hotspot rehearsal. A wired router or another interface can be selected explicitly.
  const wifi = interfaces.find(({ name }) => /wi-?fi|wireless|wlan|^wl/i.test(name));
  return wifi?.address ?? interfaces[0]?.address;
}

export async function createLanJoins(ip: string, port: number) {
  return Promise.all(role.options.map(async role => {
    const url = `http://${ip}:${port}/${role}`;
    const qr = await QRCode.toDataURL(url, { width: 192 });
    return { role, url, qr };
  }));
}

function terminalQr(url: string) {
  const { modules } = QRCode.create(url);
  const quietZone = 4;
  const width = modules.size + 2 * quietZone;
  return Array.from({ length: width }, (_, row) => {
    const y = row - quietZone;
    let output = "\x1b[47m";
    let dark = false;
    for (let column = 0; column < width; column++) {
      const x = column - quietZone;
      const filled = y >= 0 && y < modules.size && x >= 0 && x < modules.size && Boolean(modules.get(y, x));
      if (filled !== dark) {
        output += filled ? "\x1b[40m" : "\x1b[47m";
        dark = filled;
      }
      output += "  ";
    }
    return output + "\x1b[0m";
  }).join("\n");
}

export function printLanJoins(joins: Awaited<ReturnType<typeof createLanJoins>>) {
  if (!joins.length) {
    console.log("No LAN IPv4 address found. Connect to the demo network and restart locotOS.");
    return;
  }
  for (const { role, url } of joins) {
    console.log(`${role} ${url}\n${terminalQr(url)}`);
  }
}
