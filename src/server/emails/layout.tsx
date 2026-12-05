import "server-only";
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import { colourTokens as c } from "@/styles/tokens";
import type { ReactNode } from "react";

/**
 * The one email layout (P2-11, DESIGN §14 copy and tone). Light only: dark-mode clients that invert colours get
 * `color-scheme: light`, and every block sets its own text colour on its own background, so nothing falls back to
 * a client default (each pair is checked ≥ 4.5:1 in layout.test.ts). Web-safe fonts; no images (blocked by
 * default in many clients), so the wordmark is text.
 */
export const EMAIL_COLOURS = {
  page: c.pearl,
  card: c.surface,
  text: c.ink,
  muted: c["ink-2"],
  brand: c["gold-deep"],
  buttonText: c.surface,
  line: c.line,
} as const;

/** Text/background pairs the layout uses (the contrast test reads this list). */
export const EMAIL_CONTRAST_PAIRS = [
  { fg: "text", bg: "card", use: "body text" },
  { fg: "muted", bg: "card", use: "secondary text" },
  { fg: "brand", bg: "card", use: "wordmark, links" },
  { fg: "buttonText", bg: "brand", use: "button label" },
  { fg: "muted", bg: "page", use: "footer" },
] as const satisfies readonly {
  fg: keyof typeof EMAIL_COLOURS;
  bg: keyof typeof EMAIL_COLOURS;
  use: string;
}[];

const FONT = "Helvetica, Arial, sans-serif";

export function EmailLayout(props: {
  preview: string;
  heading: string;
  appUrl: string;
  /** Why this mail came (transactional: it always relates to the reader's own account or shop). */
  reason: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <Html lang="en-GB">
      <Head>
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      <Preview>{props.preview}</Preview>
      <Body
        style={{
          backgroundColor: EMAIL_COLOURS.page,
          color: EMAIL_COLOURS.text,
          fontFamily: FONT,
          margin: 0,
          padding: "24px 0",
        }}
      >
        <Container
          style={{
            backgroundColor: EMAIL_COLOURS.card,
            color: EMAIL_COLOURS.text,
            maxWidth: 520,
            margin: "0 auto",
            padding: "32px 24px",
            borderRadius: 16,
            border: `1px solid ${EMAIL_COLOURS.line}`,
          }}
        >
          <Text
            style={{
              fontSize: 13,
              letterSpacing: 1.5,
              fontWeight: 700,
              color: EMAIL_COLOURS.brand,
              backgroundColor: EMAIL_COLOURS.card,
              margin: 0,
            }}
          >
            MOZ REWARDS
          </Text>
          <Heading
            as="h1"
            style={{
              fontSize: 24,
              lineHeight: "32px",
              margin: "16px 0 8px",
              color: EMAIL_COLOURS.text,
              backgroundColor: EMAIL_COLOURS.card,
              fontFamily: FONT,
            }}
          >
            {props.heading}
          </Heading>
          {props.children}
        </Container>
        <Container style={{ maxWidth: 520, margin: "0 auto", padding: "16px 24px" }}>
          <Text
            style={{
              fontSize: 12,
              lineHeight: "18px",
              color: EMAIL_COLOURS.muted,
              backgroundColor: EMAIL_COLOURS.page,
              margin: 0,
            }}
          >
            {props.reason} Moz Rewards, United Kingdom ·{" "}
            <Link href={props.appUrl} style={{ color: EMAIL_COLOURS.muted }}>
              {new URL(props.appUrl).host}
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

export function Para(props: { children: ReactNode; small?: boolean }): React.JSX.Element {
  return (
    <Text
      style={{
        fontSize: props.small ? 14 : 16,
        lineHeight: props.small ? "20px" : "24px",
        color: props.small ? EMAIL_COLOURS.muted : EMAIL_COLOURS.text,
        backgroundColor: EMAIL_COLOURS.card,
      }}
    >
      {props.children}
    </Text>
  );
}

/** The call to action as a button, then the same link as text (some clients strip buttons). */
export function Cta(props: { href: string; label: string; note?: string }): React.JSX.Element {
  return (
    <>
      <Section style={{ margin: "24px 0" }}>
        <Button
          href={props.href}
          style={{
            backgroundColor: EMAIL_COLOURS.brand,
            color: EMAIL_COLOURS.buttonText,
            borderRadius: 12,
            padding: "14px 24px",
            fontSize: 16,
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          {props.label}
        </Button>
      </Section>
      <Text
        style={{
          fontSize: 14,
          lineHeight: "20px",
          color: EMAIL_COLOURS.muted,
          backgroundColor: EMAIL_COLOURS.card,
        }}
      >
        {props.note ?? "Or copy this link into your browser:"}
        <br />
        <Link href={props.href} style={{ color: EMAIL_COLOURS.brand, wordBreak: "break-all" }}>
          {props.href}
        </Link>
      </Text>
    </>
  );
}

export function Rule(): React.JSX.Element {
  return <Hr style={{ borderColor: EMAIL_COLOURS.line, margin: "24px 0" }} />;
}

/** A label/value list (invoice lines, plan details). */
export function Facts(props: { rows: readonly (readonly [string, string])[] }): React.JSX.Element {
  return (
    <Section style={{ margin: "16px 0" }}>
      {props.rows.map(([label, value]) => (
        <Text
          key={label}
          style={{
            // The body size (16 px, as Para): 15 px was off the type scale (P2-B close design review).
            fontSize: 16,
            lineHeight: "24px",
            margin: "0 0 4px",
            color: EMAIL_COLOURS.text,
            backgroundColor: EMAIL_COLOURS.card,
          }}
        >
          <span style={{ color: EMAIL_COLOURS.muted }}>{label}:</span> {value}
        </Text>
      ))}
    </Section>
  );
}
