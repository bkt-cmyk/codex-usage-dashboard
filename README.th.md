# AI Usage Dashboard (Claude + Codex)

[English](README.md) | **ภาษาไทย**

ข้อความ Discord ข้อความเดียวที่บอกว่าใช้แพ็กเกจ **Claude** และ **OpenAI Codex** ไปแล้วเท่าไร ทั้งรอบ **session** (5 ชั่วโมง) และรอบ **สัปดาห์** อัปเดตเองทุก 5 นาที

- อ่าน usage จาก `claude` และ `codex` CLI ที่ล็อกอินไว้ในเครื่อง ไม่ใช้คุกกี้เบราว์เซอร์ ไม่ scrape และไม่พึ่ง Hermes
- ส่งเข้า Discord ผ่าน **webhook** ไม่ต้องมีบอต ไม่ต้องให้สิทธิ์เซิร์ฟเวอร์
- ไม่เก็บข้อมูล มีแค่ ID ของข้อความใน `.env` ส่วนค่าล่าสุดที่อ่านได้อยู่ในหน่วยความจำ
- ไม่มี dependency ตอนรัน ใช้แค่ Node.js 22.13 ขึ้นไป

## หน้าตา

```
📊 AI Usage
──────────────
✅ Codex · Pro
Session (5h) 🟢 ████░░░░░░░░░░░ 23.5% used
  Resets in 52 minutes · 18 December 2026 15:38
Weekly 🟢 █████████░░░░░░ 61% used
  Resets in 3 days · 21 December 2026 14:38
──────────────
⚠️ Claude
Session (5h) 🟢 █░░░░░░░░░░░░░░ 8% used
Weekly 🟡 █████████████░░ 85% used
  ⚠️ claude /usage did not finish in time. Showing values from 5 minutes ago.
──────────────
Updated 1 minute ago · every 5 minutes · v2.0.0
```

เวลารีเซ็ตใช้ timestamp ของ Discord ทุกคนจึงเห็นเป็นเวลาท้องถิ่นของตัวเอง แถบสีด้านข้างเป็นสีเหลืองเมื่อถึง 70% และสีแดงเมื่อถึง 90% ข้อความในการ์ดเป็นภาษาอังกฤษ

ถ้ามีอะไรพัง จะเปลี่ยนเฉพาะส่วนของตัวที่พัง และบอกว่าต้องทำอะไร:

| สถานะ | สิ่งที่ต้องทำ |
| --- | --- |
| `not_installed` | ติดตั้ง CLI หรือตั้ง `CLAUDE_BIN` / `CODEX_BIN` |
| `not_logged_in` | รัน `codex login` หรือ `claude auth login` ด้วย user ที่รัน service |
| `unavailable` | ล็อกอินด้วย API key ไม่มีลิมิตแบบ session/weekly ต้องล็อกอินด้วยแพ็กเกจ |
| `timeout` | เพิ่ม `CLI_TIMEOUT_SECONDS` ระหว่างนั้นจะแสดงค่าเดิมไว้ |
| `rate_limited` | รอ Claude Code จำกัดความถี่การดึง usage |
| `parse_failed` / `schema_changed` | อัปเดตโปรเจกต์นี้ เพราะ CLI เปลี่ยนรูปแบบผลลัพธ์ |
| `cli_error` | ดู `journalctl --user -u ai-usage-dashboard` |

## สิ่งที่ต้องมี

- Linux ที่มี systemd (ระบบอื่นใช้ได้ แต่ต้องรันโปรเซสเอง)
- Node.js 22.13 ขึ้นไป
- อย่างน้อยหนึ่งตัว:
  - [Codex CLI](https://github.com/openai/codex) ล็อกอินด้วย ChatGPT (`codex login`)
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) ล็อกอินด้วยแพ็กเกจ Pro, Max, Team หรือ Enterprise (`claude auth login`)
- Discord webhook: ตั้งค่าช่อง → Integrations → Webhooks → New Webhook → Copy Webhook URL

เช็กก่อนติดตั้งว่าอ่าน usage ได้:

```bash
node src/cli.js check
```

## ติดตั้ง

รันด้วย user ที่ล็อกอิน `codex` และ `claude` ไว้ ไม่ต้องใช้ root

```bash
git clone https://github.com/bkt-cmyk/codex-usage-dashboard.git
cd codex-usage-dashboard
./install.sh
```

ตัวติดตั้งจะ:

1. เช็ก Node.js และ CLI ทั้งสองตัว
2. ถาม webhook URL (พิมพ์แล้วไม่แสดงบนจอ) และตรวจด้วยคำขอแบบอ่านอย่างเดียว
3. ถามก่อนโพสต์ข้อความ dashboard แล้วบันทึก ID
4. เขียน `.env` ด้วยสิทธิ์ `600`
5. ติดตั้งและเปิด systemd **user** service ชื่อ `ai-usage-dashboard`

ลองดูก่อนโดยไม่เปลี่ยนอะไรเลย: `./install.sh --dry-run`

ตัวเลือกอื่น:

| คำสั่ง | ทำอะไร |
| --- | --- |
| `./install.sh --repair` | โพสต์ข้อความใหม่ (ถ้าข้อความเดิมถูกลบ) และถาม webhook ใหม่ถ้าอันเดิมใช้ไม่ได้แล้ว |
| `./install.sh --uninstall` | หยุดและลบ service แล้วถามก่อนลบข้อความหรือ `.env` |
| `./install.sh --non-interactive --yes` | สำหรับ automation อ่าน `DISCORD_WEBHOOK_URL` จาก environment และอนุญาตให้โพสต์ |
| `./install.sh --no-service` | ตั้ง `.env` และข้อความอย่างเดียว |

ถ้าอยากให้ service ทำงานต่อหลัง logout: `sudo loginctl enable-linger $USER`

## การตั้งค่า

ทุกอย่างอยู่ใน `.env` (ดู [`.env.example`](.env.example)) แก้แล้วสั่ง `systemctl --user restart ai-usage-dashboard`

| ตัวแปร | ค่าเริ่มต้น | ความหมาย |
| --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | ต้องมี | webhook ที่ใช้ส่ง ให้ดูแลเหมือนรหัสผ่าน |
| `DISCORD_MESSAGE_ID` | ตัวติดตั้งตั้งให้ | ข้อความที่จะถูกแก้ทุกรอบ |
| `DISCORD_THREAD_ID` | ว่าง | ใส่เมื่อ webhook โพสต์ลงเธรดหรือโพสต์ในฟอรัม |
| `PROVIDERS` | `codex,claude` | อ่าน CLI ตัวไหนบ้าง |
| `UPDATE_INTERVAL_MINUTES` | `5` | อัปเดตทุกกี่นาที (1 ถึง 60) |
| `CLI_TIMEOUT_SECONDS` | `30` | เวลาสูงสุดต่อการเรียก CLI หนึ่งครั้ง (5 ถึง 300) |
| `CODEX_BIN`, `CLAUDE_BIN` | `codex`, `claude` | path เต็มถ้า CLI ไม่อยู่ใน `PATH` ของ service |
| `DASHBOARD_TITLE` | `AI Usage` | หัวข้อของข้อความ |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` หรือ `error` |

## คำสั่ง

```bash
node src/cli.js check [--json]     # อ่าน usage หนึ่งครั้งแล้วพิมพ์ออกมา ไม่ส่งอะไร
node src/cli.js preview            # พิมพ์ payload ของ Discord ไม่ส่งอะไร
node src/cli.js verify-webhook     # ตรวจ webhook ด้วย GET
node src/cli.js update-once        # อ่านแล้วแก้ข้อความหนึ่งครั้ง
node src/cli.js run                # สิ่งที่ service รัน: อัปเดตทุก N นาที
node src/cli.js --help
```

ใช้ `--config PATH` เพื่ออ่านการตั้งค่าจากไฟล์อื่นแทน `./.env`

exit code ตาม sysexits: `0` ปกติ, `1` มีตัวที่อ่านไม่ได้ (`check`), `64` ใช้คำสั่งผิด, `69` Discord ปฏิเสธ webhook หรือข้อความ, `70` ข้อผิดพลาดภายใน, `78` ตั้งค่าผิด systemd จะไม่รีสตาร์ตเมื่อเจอ `69` หรือ `78` เพราะรีสตาร์ตไปก็แก้ไม่ได้

## อ่าน usage อย่างไร

**Codex**: เปิด `codex app-server` แล้วถามผ่าน JSON-RPC (`initialize`, `account/read`, `account/rateLimits/read`) คำตอบมีช่อง `primary` และ `secondary` พร้อม `usedPercent`, `windowDurationMins` และ `resetsAt` ชัดเจน จึงไม่ต้องแกะข้อความ และไม่อ่านหรือแสดงอีเมลบัญชี

**Claude**: รัน `claude auth status` (JSON) แล้วรัน `claude -p "/usage" --output-format json --no-session-persistence --strict-mcp-config` ในโฟลเดอร์ชั่วคราวที่ว่างเปล่า Claude Code ยังไม่มีผลลัพธ์ usage แบบที่เครื่องอ่านได้ จึงแกะข้อความใน `result` แบบยืดหยุ่น โดยหาคำว่า session และ week, เปอร์เซ็นต์ และเวลารีเซ็ต ถ้ารูปแบบเปลี่ยน ส่วนของ Claude จะบอกเอง และ Codex ยังทำงานต่อได้ รัน `node src/cli.js check` เพื่อดูว่าอ่านได้อะไร

CLI ทั้งสองตัวรันใน process group ของตัวเองพร้อมจำกัดเวลา และได้ environment ที่ไม่มีตัวแปร `DISCORD_*` เลย webhook URL จึงไม่หลุดไปถึง CLI

## ความปลอดภัย

- webhook URL อยู่ใน `.env` (สิทธิ์ `600`) เท่านั้น ไม่ถูกเขียนลง log และไม่ถูกส่งเป็น argument ของคำสั่ง ทุกบรรทัด log ผ่านตัวกรองที่ลบ webhook URL, token, key และอีเมล
- ส่งด้วย `allowed_mentions: { parse: [] }` และ escape Markdown ทุกข้อความจาก CLI จึงไม่มีอะไร ping ใครได้
- service รันพร้อม systemd hardening (`NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`, `UMask=0077`) แต่ home ยังเขียนได้ เพราะ CLI ทั้งสองต้องต่ออายุการล็อกอินของตัวเองที่นั่น
- เมื่อ Discord ตอบ `401`, `403` หรือ `404` โปรเซสจะหยุดแทนการลองซ้ำ เพื่อไม่ให้คำขอที่ผิดสะสมจน Discord แบน IP

## พัฒนา

```bash
npm ci
npm test            # node --test
npm run coverage    # ล้มถ้า coverage บรรทัดต่ำกว่า 90%
npm run lint        # ESLint
npm run lint:sh     # ShellCheck กับ install.sh
```

เทสใช้ `codex` และ `claude` ปลอม (`test/fixtures/bin`) กับเซิร์ฟเวอร์ Discord ปลอมในเครื่อง ไม่ต้องใช้บัญชีจริงและไม่ส่งอะไรออกไปไหน

## License

[MIT](LICENSE)
