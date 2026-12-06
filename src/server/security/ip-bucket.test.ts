import { describe, expect, it } from "vitest";
import { ipAggregateBucket, ipBucket } from "./ip-bucket";

describe("[P0-19] ipBucket: per-IP limits key IPv6 by its /64", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:0db8:0001:0002::/64"],
    ["2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002::/64"],
    ["2001:DB8:1:2::9", "2001:0db8:0001:0002::/64"],
    ["2001:db8::1", "2001:0db8:0000:0000::/64"],
    ["::1", "0000:0000:0000:0000::/64"],
    ["fe80::1%eth0", "fe80:0000:0000:0000::/64"],
    ["::ffff:198.51.100.4", "198.51.100.4"],
    ["64:ff9b::192.0.2.1", "0064:ff9b:0000:0000::/64"],
    ["local", "local"],
    ["unknown", "unknown"],
  ])("%s → %s", (ip, bucket) => {
    expect(ipBucket(ip)).toBe(bucket);
  });

  it("every address inside one /64 shares a bucket; the neighbouring /64 does not", () => {
    const a = ipBucket("2001:db8:aaaa:1::1");
    expect(ipBucket("2001:db8:aaaa:1:dead:beef:0:1")).toBe(a);
    expect(ipBucket("2001:db8:aaaa:2::1")).not.toBe(a);
  });
});

describe("[P2-16] ipAggregateBucket: IPv6 limits also aggregate per /48 (FOLLOWUPS 40)", () => {
  it.each([
    ["2001:db8:1:2:3:4:5:6", "2001:0db8:0001::/48"],
    ["2001:DB8:1:ffff::9", "2001:0db8:0001::/48"],
    ["2001:db8::1", "2001:0db8:0000::/48"],
    ["::1", "0000:0000:0000::/48"],
    ["fe80::1%eth0", "fe80:0000:0000::/48"],
    ["64:ff9b::192.0.2.1", "0064:ff9b:0000::/48"],
  ])("%s → %s", (ip, bucket) => {
    expect(ipAggregateBucket(ip)).toBe(bucket);
  });

  it.each([
    ["IPv4", "203.0.113.7"],
    ["IPv4-mapped IPv6 (an IPv4 client)", "::ffff:198.51.100.4"],
    ["'local'", "local"],
    ["'unknown'", "unknown"],
    ["an empty string", ""],
    ["malformed IPv6", "2001:db8:::1"],
    ["a hextet out of range", "2001:db8:1:2:3:4:5:10000"],
    ["a prefix, not an address", "2001:db8:1::/48"],
  ])("%s gets no aggregate bucket", (_, ip) => {
    expect(ipAggregateBucket(ip)).toBeNull();
  });

  it("every /64 inside one /48 shares the aggregate bucket while keeping its own /64 bucket", () => {
    const agg = ipAggregateBucket("2001:db8:aaaa:1::1");
    for (const ip of ["2001:db8:aaaa:2::1", "2001:db8:aaaa:ffff:dead:beef:0:1"]) {
      expect(ipAggregateBucket(ip)).toBe(agg);
      expect(ipBucket(ip)).not.toBe(ipBucket("2001:db8:aaaa:1::1"));
    }
    expect(ipAggregateBucket("2001:db8:aaab:1::1")).not.toBe(agg);
  });

  it("malformed input keeps its per-IP bucket unchanged (as before)", () => {
    expect(ipBucket("2001:db8:::1")).toBe("2001:db8:::1");
    expect(ipBucket("")).toBe("");
  });
});
