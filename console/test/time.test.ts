import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import {
  createTimeFormats,
  formatRelativeTime,
  parseTimestamp,
  readTimeZone,
  timeZoneCookie,
  timeZoneOptions,
} from "~/lib/time";
import { TimeZoneProvider } from "~/lib/time-zone";
import { RelativeTime } from "~/ui/relative-time";

void test("the timezone survives a reload but is scoped to the browser session", () => {
  const cookie = timeZoneCookie("America/Chicago", true);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Secure/);
  assert.doesNotMatch(cookie, /Expires|Max-Age/i);
  assert.equal(readTimeZone("other=1; " + cookie.split(";")[0]), "America/Chicago");
  assert.equal(readTimeZone(null), "UTC");
  assert.equal(readTimeZone("kmc_timezone=invalid"), "UTC");
});

void test("common zones, the browser zone and a previous selection each appear once", () => {
  const options = timeZoneOptions("America/Denver", "Pacific/Auckland");
  assert.equal(options[0].value, "UTC");
  assert.equal(new Set(options.map((o) => o.value)).size, options.length);
  assert.equal(options.find((o) => o.browser)?.label, "Mountain Time");
  assert.ok(options.some((o) => o.value === "Pacific/Auckland"));
  assert.ok(
    timeZoneOptions("Australia/Perth", "UTC").some(
      (o) => o.browser && o.value === "Australia/Perth",
    ),
  );
});

void test("charts and popovers use the offset at the sample time, including DST", () => {
  const us = createTimeFormats("America/Denver");
  const summer = Date.parse("2026-07-05T00:26:03Z");
  const winter = Date.parse("2026-01-05T00:26:03Z");
  assert.equal(us.date.format(summer), "Jul 4");
  assert.equal(us.clock.format(summer), "18:26");
  assert.match(us.sample.format(summer), /Jul 4.*18:26 MDT/);
  assert.match(us.absolute.format(summer), /Jul 4, 2026.*18:26:03 MDT/);
  assert.match(us.absolute.format(winter), /Jan 4, 2026.*17:26:03 MST/);
  assert.equal(createTimeFormats("Asia/Kolkata").clock.format(summer), "05:56");
  assert.equal(createTimeFormats("UTC").clock.format(summer), "00:26");
});

void test("elapsed ages stay compact and other timestamps show their direction", () => {
  assert.equal(formatRelativeTime(0, 0), "now");
  assert.equal(formatRelativeTime(0, 59999), "59s ago");
  assert.equal(formatRelativeTime(0, 60000), "1m ago");
  assert.equal(formatRelativeTime(3600000, 0), "in 1h");
  assert.equal(formatRelativeTime(0, 48 * 3600000, true), "2d");
  assert.equal(formatRelativeTime(0, 365 * 86400000, true), "1y");
});

void test("server rendering uses the shared initial clock and preserves the instant", () => {
  const iso = "2026-07-05T00:26:03.000Z";
  const initialNow = Date.parse(iso) + 90000;
  for (const value of [iso, new Date(iso), Date.parse(iso)]) {
    const props = {
      initialTimeZone: "America/Denver",
      initialNow,
      children: createElement(RelativeTime, { value }),
    };
    const html = renderToStaticMarkup(
      createElement(MantineProvider, null, createElement(TimeZoneProvider, props)),
    );
    assert.ok(html.includes(`dateTime="${iso}"`));
    assert.match(html, />1m ago<\/time>/);
  }
  for (const value of [undefined, null, "", "—", "bad date", new Date(NaN)]) {
    assert.equal(parseTimestamp(value), null);
  }
});
