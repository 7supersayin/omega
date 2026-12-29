import { expect, it } from "vitest";
import { hasLedHome, isSurelyOwnAddress, ownNetworkHost } from "./card-facts.js";

const OWN = [
  "http://localhost:3000/",
  "http://localhost./",
  "http://localhost.localdomain:3000/",
  "http://localhost4/",
  "http://localhost4.localdomain4/",
  "http://localhost6/",
  "http://localhost6.localdomain6/",
  "http://shop.localhost/",
  "http://127.0.0.1:8080/a",
  "http://127.3.2.1/",
  "http://0.0.0.0:3000/",
  "http://[::1]:5173/",
  "http://[::ffff:127.0.0.1]/",
  "http://[fd00::4]/",
  "http://192.168.1.4/",
  "http://10.0.0.7/",
  "http://172.17.0.1/",
  "http://printer.local/",
  "http://host.docker.internal:8080/",
];
const ELSEWHERE = [
  "http://localhost.shop.example/",
  "http://localhost.localdomain.shop.example/",
  "http://localhost4.shop.example/",
  "http://127.0.0.1.shop.example/a",
  "http://10.shop.example/",
  "http://192.168.1.4.shop.example/",
  "http://[::ffff:203.0.113.7]/",
];

it("knows an address on this computer and in the person's own network", () => {
  for (const address of OWN) expect(isSurelyOwnAddress(address), address).toBe(true);
  for (const address of ELSEWHERE) {
    expect(isSurelyOwnAddress(address), address).toBe(false);
    // A card asks about each of these every time.
    expect(ownNetworkHost(address), address).toBeDefined();
  }
  expect(isSurelyOwnAddress("https://shop.example/")).toBe(false);
});

it("knows where a page of the web may send the browser", () => {
  for (const asked of ["https://shop.example/", ...ELSEWHERE]) {
    for (const own of OWN) expect(hasLedHome(asked, own), `${asked} ${own}`).toBe(true);
    // A page may go on to its own address.
    expect(hasLedHome(asked, asked), asked).toBe(false);
  }
  for (const own of OWN) expect(hasLedHome(own, "http://localhost:3000/cart"), own).toBe(false);
  expect(hasLedHome("https://shop.example/", ELSEWHERE[0]!)).toBe(true);
});
