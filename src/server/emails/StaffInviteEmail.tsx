import "server-only";
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import { render } from "@react-email/render";
import { colourTokens as c } from "@/styles/tokens";

/**
 * Staff invite email (P2-04). UK English, plain and short; the P2-11 email templates restyle it (CARRIED). The
 * link appears as a button and as text. Never log the rendered output: it carries the single-use invite token.
 */
export const STAFF_INVITE_EXPIRY = "7 days";

export type StaffInviteEmailInput = {
  url: string;
  shopName: string;
  role: "owner" | "staff";
  inviterName: string;
};

const roleLabel = (role: StaffInviteEmailInput["role"]): string =>
  role === "owner" ? "an owner" : "a member of the team";

export const staffInviteSubject = (shopName: string): string =>
  `You're invited to join ${shopName} on Moz Rewards`;

function StaffInviteEmail(p: StaffInviteEmailInput): React.JSX.Element {
  return (
    <Html lang="en-GB">
      <Head />
      <Preview>
        {p.inviterName} invited you to {p.shopName}. The link works once and expires in{" "}
        {STAFF_INVITE_EXPIRY}.
      </Preview>
      <Body
        style={{
          backgroundColor: c.pearl,
          color: c.ink,
          fontFamily: "Helvetica, Arial, sans-serif",
        }}
      >
        <Container style={{ maxWidth: 480, margin: "0 auto", padding: "32px 24px" }}>
          <Text style={{ fontSize: 14, letterSpacing: 1, color: c["gold-deep"], margin: 0 }}>
            MOZ REWARDS
          </Text>
          <Heading as="h1" style={{ fontSize: 24, lineHeight: "32px", margin: "16px 0 8px" }}>
            Join {p.shopName}
          </Heading>
          <Text style={{ fontSize: 16, lineHeight: "24px", color: c["ink-2"] }}>
            {p.inviterName} invited you to join {p.shopName} as {roleLabel(p.role)}. You&apos;ll set
            a password and turn on two-step verification with an authenticator app.
          </Text>
          <Section style={{ margin: "24px 0" }}>
            <Button
              href={p.url}
              style={{
                backgroundColor: c["gold-deep"],
                color: c.surface,
                borderRadius: 12,
                padding: "14px 24px",
                fontSize: 16,
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              Accept the invite
            </Button>
          </Section>
          <Text style={{ fontSize: 14, lineHeight: "20px", color: c["ink-2"] }}>
            Or copy this link into your browser. It works once and expires in {STAFF_INVITE_EXPIRY}:
            <br />
            <span style={{ wordBreak: "break-all" }}>{p.url}</span>
          </Text>
          <Hr style={{ borderColor: c.line, margin: "24px 0" }} />
          <Text style={{ fontSize: 13, lineHeight: "20px", color: c["ink-2"] }}>
            Not expecting this? You can ignore this email. Nobody joins without the link.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

export async function renderStaffInviteEmail(
  input: StaffInviteEmailInput,
): Promise<{ subject: string; html: string; text: string }> {
  const html = await render(<StaffInviteEmail {...input} />);
  const text = [
    `Join ${input.shopName}`,
    "",
    `${input.inviterName} invited you to join ${input.shopName} as ${roleLabel(input.role)}. You'll set a password and turn on two-step verification with an authenticator app.`,
    "",
    `Open the link below to accept. It works once and expires in ${STAFF_INVITE_EXPIRY}.`,
    "",
    input.url,
    "",
    "Not expecting this? You can ignore this email. Nobody joins without the link.",
  ].join("\n");
  return { subject: staffInviteSubject(input.shopName), html, text };
}

/**
 * Sent when a staff invite gave an existing customer account a password (design check HIGH 3): if it wasn't them,
 * they know at once. No link and no token.
 */
export async function renderPasswordAddedEmail(
  shopName: string,
): Promise<{ subject: string; html: string; text: string }> {
  const lines = [
    "A password was added to your Moz Rewards account",
    "",
    `You accepted an invite to join ${shopName}, so your account now signs in with a password and an authenticator app.`,
    "",
    "If this wasn't you, reply to this email straight away so we can lock the account.",
  ];
  const html = await render(
    <Html lang="en-GB">
      <Head />
      <Body
        style={{
          backgroundColor: c.pearl,
          color: c.ink,
          fontFamily: "Helvetica, Arial, sans-serif",
        }}
      >
        <Container style={{ maxWidth: 480, margin: "0 auto", padding: "32px 24px" }}>
          <Heading as="h1" style={{ fontSize: 22, lineHeight: "30px", margin: "0 0 8px" }}>
            {lines[0]}
          </Heading>
          <Text style={{ fontSize: 16, lineHeight: "24px", color: c["ink-2"] }}>{lines[2]}</Text>
          <Text style={{ fontSize: 14, lineHeight: "20px", color: c["ink-2"] }}>{lines[4]}</Text>
        </Container>
      </Body>
    </Html>,
  );
  return {
    subject: "A password was added to your Moz Rewards account",
    html,
    text: lines.join("\n"),
  };
}
