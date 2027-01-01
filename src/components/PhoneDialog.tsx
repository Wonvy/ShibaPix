import { Copy, Smartphone } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { api, type LanStatus } from "../lib/api";
import { useT } from "../lib/i18n";
import { pickDirectory } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, IconButton, Modal, Select, Switch, TextInput } from "./ui";

/** QR codes need dark dots on a light quiet zone, whatever the theme. */
export function QrCode({ rows, label }: { rows: string[]; label: string }) {
  const size = rows.length + 8;
  const path = rows
    .flatMap((row, y) => [...row].map((dot, x) => (dot === "1" ? `M${x + 4} ${y + 4}h1v1h-1z` : "")))
    .join("");
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className="w-full rounded-xl">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#111" />
    </svg>
  );
}

const MIN_PASSWORD = 6;

function Option({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-fg">{label}</div>
        <div className="truncate text-[12px] text-fg-3" title={hint}>
          {hint}
        </div>
      </div>
      {children}
    </div>
  );
}

/** What phones may do besides looking: sign in without the code, and add files. */
function PhoneOptions({
  status,
  login,
  busy,
  act,
}: {
  status: LanStatus;
  login?: string;
  busy: boolean;
  act: (call: () => Promise<LanStatus>) => Promise<void>;
}) {
  const t = useT();
  const [password, setPassword] = useState<string | null>(null);
  const { enabled, dir, by_month } = status.upload;

  const chooseFolder = async () => {
    const picked = await pickDirectory(dir ?? undefined);
    if (picked) await act(() => api.lanSetUpload(true, { dir: picked }));
  };

  return (
    <div className="space-y-3.5 rounded-lg bg-hover p-3">
      <Option
        label={t("phone.password")}
        hint={
          !status.password_set
            ? t("phone.passwordHint")
            : login
              ? t("phone.passwordAt", { url: login })
              : t("phone.passwordSet")
        }
      >
        <Switch
          label={t("phone.password")}
          checked={status.password_set || password !== null}
          disabled={busy}
          onChange={(on) => {
            setPassword(on ? "" : null);
            if (!on && status.password_set) void act(() => api.lanSetPassword(""));
          }}
        />
      </Option>
      {password !== null ? (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.lanSetPassword(password)).then(() => setPassword(null));
          }}
        >
          <TextInput
            type="password"
            autoFocus
            autoComplete="new-password"
            aria-label={t("phone.newPassword", { n: MIN_PASSWORD })}
            placeholder={t("phone.newPassword", { n: MIN_PASSWORD })}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={busy || [...password].length < MIN_PASSWORD}>
            {t("phone.savePassword")}
          </Button>
        </form>
      ) : (
        status.password_set && (
          <Button size="sm" onClick={() => setPassword("")}>
            {t("phone.changePassword")}
          </Button>
        )
      )}
      <Option label={t("phone.import")} hint={enabled && dir ? dir : t("phone.importHint")}>
        <Switch
          label={t("phone.import")}
          checked={enabled}
          disabled={busy}
          onChange={(on) => void (on && !dir ? chooseFolder() : act(() => api.lanSetUpload(on)))}
        />
      </Option>
      {enabled && (
        <>
          <Button size="sm" onClick={() => void chooseFolder()}>
            {t("phone.changeFolder")}
          </Button>
          <Option label={t("phone.byMonth")} hint={t("phone.byMonthHint")}>
            <Switch
              label={t("phone.byMonth")}
              checked={by_month}
              disabled={busy}
              onChange={(on) => void act(() => api.lanSetUpload(true, { by_month: on }))}
            />
          </Option>
        </>
      )}
    </div>
  );
}

export function PhoneDialog() {
  const t = useT();
  const open = useUi((s) => s.phoneOpen);
  const setOpen = useUi((s) => s.setPhoneOpen);
  const setRunning = useUi((s) => s.setPhoneRunning);
  const [status, setStatus] = useState<LanStatus | null>(null);
  const [ip, setIp] = useState("");
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (call: () => Promise<LanStatus>) => {
      const next = await call();
      setStatus(next);
      setRunning(next.running);
    },
    [setRunning],
  );

  const act = async (call: () => Promise<LanStatus>) => {
    setBusy(true);
    try {
      await run(call);
    } catch (err) {
      toast(String(err), "error");
    }
    setBusy(false);
  };

  // Keeps the device count current, and notices a changed network address.
  useEffect(() => {
    if (!open) return;
    const refresh = () => void run(api.lanStatus).catch(console.error);
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [open, run]);

  const address = status?.addresses.find((a) => a.ip === ip) ?? status?.addresses[0];

  return (
    <Modal
      open={open}
      onClose={() => setOpen(false)}
      title={t("phone.title")}
      width="max-w-sm"
      footer={
        status?.running ? (
          <>
            <span className="tabular mr-auto text-[12.5px] text-fg-3" role="status">
              {t("phone.devices", { n: status.devices })}
            </span>
            <Button disabled={busy} onClick={() => void act(api.lanStop)}>
              {t("phone.stop")}
            </Button>
          </>
        ) : (
          <Button variant="primary" busy={busy} onClick={() => void act(api.lanStart)}>
            <Smartphone size={14} /> {t("phone.start")}
          </Button>
        )
      }
    >
      {!status?.running ? (
        <div className="space-y-2.5 text-[13px] leading-relaxed text-fg-2">
          <p>{t("phone.intro")}</p>
          <p className="text-fg-3">{t("phone.privacy")}</p>
          {status && <PhoneOptions status={status} busy={busy} act={act} />}
        </div>
      ) : address ? (
        <div className="space-y-3">
          <div className="mx-auto w-56">
            <QrCode rows={address.qr} label={t("phone.scan")} />
          </div>
          <p className="text-center text-[13px] text-fg">{t("phone.scan")}</p>
          <div className="flex items-center gap-1.5">
            {status.addresses.length > 1 ? (
              <Select
                className="min-w-0 flex-1"
                aria-label={t("phone.network")}
                value={address.ip}
                onChange={(e) => setIp(e.target.value)}
              >
                {status.addresses.map((a) => (
                  <option key={a.ip} value={a.ip}>
                    {a.interface} · {a.ip}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="tabular min-w-0 flex-1 truncate text-center text-[12.5px] text-fg-3">
                {address.interface} · {address.ip}
              </span>
            )}
            <IconButton
              label={t("phone.copy")}
              onClick={() =>
                void navigator.clipboard.writeText(address.url).then(
                  () => toast(t("phone.copied")),
                  (err) => toast(String(err), "error"),
                )
              }
            >
              <Copy size={14} />
            </IconButton>
          </div>
          <PhoneOptions status={status} login={address.login_url} busy={busy} act={act} />
          <p className="text-[12px] leading-relaxed text-fg-3">{t("phone.help")}</p>
        </div>
      ) : (
        <p className="text-[13px] text-fg-2">{t("phone.noNetwork")}</p>
      )}
    </Modal>
  );
}
