"use client";

import { useId, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { ConfirmDialog } from "@/features/admin/customers/ConfirmDialog";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { FLAG_STOP, type FlagState, type PlatformSwitchKey } from "@/lib/flag-switches";
import { flagChecked, flagLocked, FlagNote } from "./FlagNote";
import { useFlagSwitch } from "./use-flag-switch";

/**
 * "Platform switches" on Content settings (fu-A-switches; FOLLOWUPS DR-02, P4-10 step C): the Market, game rewards and
 * the two pauses, without host access. The admin owner sets them, each after a confirmation that says what stops or is
 * lost (audited `feature_flag.set`); a moderator reads the state. No authenticator step: a stop must never wait.
 */

type Ask = { title: string; description: string; confirm: string; done: string };
type Words = {
  label: string;
  description: string;
  /** The state in words: [in effect on, in effect off]. */
  state: [string, string];
  on: Ask;
  off: Ask;
};

const WORDS: Record<PlatformSwitchKey, Words> = {
  marketplace: {
    label: "Market",
    description: "Customers list, browse and contact sellers.",
    state: ["on", "off"],
    on: {
      title: "Turn the Market on?",
      description:
        "The Market tab comes back for everyone, with the listings that were live before.",
      confirm: "Turn on",
      done: "The Market is on.",
    },
    off: {
      title: "Turn the Market off?",
      description:
        "Every Market page answers “not found” at once and the tab goes. Listings and reports stay as they are. Appeals stay open.",
      confirm: "Turn off",
      done: "The Market is off.",
    },
  },
  game_rewards: {
    label: "Game rewards",
    description: "Shops' gold for a Stack the Gold score.",
    state: ["on", "off"],
    on: {
      title: "Turn game rewards on?",
      description:
        "Shops with a game reward pay it again, for games started from now on. Bonuses refused while it was off stay refused.",
      confirm: "Turn on",
      done: "Game rewards are on.",
    },
    off: {
      title: "Turn game rewards off?",
      description:
        "New games earn nothing, and bonuses still waiting to be paid are refused for good. The game and its leaderboards go on.",
      confirm: "Turn off",
      done: "Game rewards are off.",
    },
  },
  game_paused: {
    label: "Pause Stack the Gold",
    description: "Hides the game, its leaderboards and the Wallet card.",
    state: ["paused", "not paused"],
    on: {
      title: "Pause Stack the Gold?",
      description:
        "The game, its leaderboards and the Wallet card go at once. A game in progress can't submit its score.",
      confirm: "Pause the game",
      done: "Stack the Gold is paused.",
    },
    off: {
      title: "Bring Stack the Gold back?",
      description: "The game, its leaderboards and the Wallet card are shown again.",
      confirm: "Bring it back",
      done: "Stack the Gold is back.",
    },
  },
  broadcasts_paused: {
    label: "Pause broadcasts",
    description: "The emergency stop: no platform broadcast is sent.",
    state: ["paused", "not paused"],
    on: {
      title: "Pause broadcasts?",
      description:
        "Nothing more is sent. A broadcast already going out stops after its current group of shops; what was sent can't be taken back.",
      confirm: "Pause broadcasts",
      done: "Broadcasts are paused.",
    },
    off: {
      title: "Send broadcasts again?",
      description:
        "Broadcasts that are due, or stopped part way, go on from where they were. Cancel one first if it must not go out.",
      confirm: "Send again",
      done: "Broadcasts are running.",
    },
  },
};

const isPlatformSwitch = (f: FlagState): f is FlagState & { key: PlatformSwitchKey } =>
  f.key in WORDS;

function State({ flag }: { flag: FlagState & { key: PlatformSwitchKey } }): React.JSX.Element {
  const [on, off] = WORDS[flag.key].state;
  return <strong data-testid={`platform-switch-state-${flag.key}`}>{flag.on ? on : off}</strong>;
}

function SwitchRow({
  given,
}: {
  given: FlagState & { key: PlatformSwitchKey };
}): React.JSX.Element {
  const noteId = useId();
  const { flag, saving, set } = useFlagSwitch(given);
  const [wanted, setWanted] = useState<boolean | null>(null);
  // Kept while the dialog closes, so its words don't change under the reader.
  const [asked, setAsked] = useState(false);
  const words = WORDS[given.key];
  const ask = asked ? words.on : words.off;
  return (
    <li className="flex flex-col gap-1" data-testid={`platform-switch-${given.key}`}>
      <Switch
        label={words.label}
        description={words.description}
        checked={flagChecked(flag)}
        disabled={saving || flagLocked(flag)}
        errorId={noteId}
        onCheckedChange={(on) => {
          setAsked(on);
          setWanted(on);
        }}
      />
      <div id={noteId} className="flex flex-col gap-1">
        <p className="text-small text-ink-2">
          Now: <State flag={{ ...flag, key: given.key }} />
        </p>
        <FlagNote flag={flag} />
      </div>
      <ConfirmDialog
        open={wanted !== null}
        title={ask.title}
        description={ask.description}
        confirm={ask.confirm}
        destructive={asked === FLAG_STOP[given.key]}
        testId={`platform-switch-${given.key}`}
        onClose={() => {
          setWanted(null);
        }}
        run={async () => {
          const problem = await set(asked, ask.done);
          if (problem === null) setWanted(null);
          return problem;
        }}
      />
    </li>
  );
}

export function PlatformSwitchesCard({
  flags,
  editable,
}: {
  flags: FlagState[];
  editable: boolean;
}): React.JSX.Element {
  const shown = flags.filter(isPlatformSwitch);
  return (
    <SettingsCard
      title="Platform switches"
      description="Turn a part of Moz Rewards off for everyone, at once. A server's own setting wins over a switch and locks it. This page sees the web server's settings only: the background worker, which pays game bonuses and sends broadcasts, has its own."
      testId="platform-switches"
    >
      {editable ? (
        <ul className="flex flex-col gap-4">
          {shown.map((f) => (
            <SwitchRow key={f.key} given={f} />
          ))}
        </ul>
      ) : (
        <>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {shown.map((f) => (
              <div key={f.key} className="flex flex-col">
                <dt className="text-small text-ink-2">{WORDS[f.key].label}</dt>
                <dd className="text-body">
                  <State flag={f} />
                  <FlagNote flag={f} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-small text-ink-2" data-testid="platform-switches-read-only">
            Only an admin owner can change these.
          </p>
        </>
      )}
    </SettingsCard>
  );
}
