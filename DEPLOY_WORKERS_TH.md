# คู่มือเปิดเว็บ ScholarQuest บน Cloudflare Workers (ฟรี ไม่หลับ)

ทำผ่านเบราว์เซอร์ได้ทั้งหมด ใช้บน Chromebook ได้ ประมาณ 10 นาที

**ทำไมใช้ Cloudflare Workers**
- แบบฟรี**ไม่หลับ** เปิดเว็บแล้วขึ้นทันที ไม่ต้องรอ 1 นาทีแบบ Render
- มีฐานข้อมูล **D1** (SQLite) ในตัว ระบบสร้างให้อัตโนมัติตอน deploy ครั้งแรก ไม่ต้องใช้ Turso และไม่ต้องคัดลอกโทเคน
- ทุกครั้งที่มีโค้ดใหม่ push ขึ้น GitHub เว็บจะอัปเดตเอง และข้อมูลผู้ใช้ไม่หาย

---

## ขั้นที่ 1: สมัคร Cloudflare

1. เข้า https://dash.cloudflare.com/sign-up แล้วสมัครด้วยอีเมล (ฟรี ไม่ต้องใช้บัตรเครดิต)
2. ยืนยันอีเมลที่ Cloudflare ส่งมา

## ขั้นที่ 2: สร้าง Worker จาก GitHub

1. ในแดชบอร์ด ไปที่เมนู **Workers & Pages** (หรือ **Compute → Workers**)
2. กด **Create application** (หรือ **Create**) แล้วเลือก **Import a repository** จากนั้นกด **Connect GitHub**
   - อนุญาตให้ Cloudflare เข้าถึง repo **Fepbeam/beamfep**
3. เลือก repo **beamfep** แล้วตั้งค่าตามนี้

   | ช่อง | ค่าที่ต้องใส่ |
   |---|---|
   | Project name | `scholarquest` (ต้องตรงกับชื่อในไฟล์ `wrangler.jsonc`) |
   | Build command | เว้นว่างไว้ |
   | Deploy command | `npx wrangler deploy` (ค่าเริ่มต้น) |
   | Branch (ถ้ามีให้เลือก ปกติอยู่ใน Advanced settings) | `claude/lucid-keller-2fj3q0` |

   > ถ้าหน้านั้นไม่มีช่องเลือก Branch ให้กดสร้างไปก่อน แล้วไปแก้ที่ **Settings → Build → Branch control** ตั้ง Production branch เป็น `claude/lucid-keller-2fj3q0` จากนั้นกด **Retry deployment**

4. กด **Deploy** (หรือ **Save and Deploy**) แล้วรอ 1–3 นาที
   - ถ้าเป็นการใช้ Workers ครั้งแรก ระบบอาจให้ตั้งชื่อ **workers.dev subdomain** ก่อน ตั้งชื่ออะไรก็ได้ เช่นชื่อเล่นของคุณ
5. เมื่อสำเร็จ จะได้ลิงก์เว็บหน้าตาประมาณ `https://scholarquest.ชื่อของคุณ.workers.dev`

## ขั้นที่ 3: ตั้งรหัสผ่านแอดมิน (สำคัญ)

ถ้ายังไม่ได้ตั้งรหัส ระบบจะ**ยังไม่สร้างบัญชีแอดมิน** เพื่อความปลอดภัย

1. เปิด Worker **scholarquest** แล้วไปที่ **Settings → Variables and Secrets**
2. กด **Add** แล้วเพิ่มค่านี้

   | Type | Variable name | Value |
   |---|---|---|
   | **Secret** | `ADMIN_PASSWORD` | รหัสแอดมินที่คุณตั้งเอง (ยาวๆ เดายาก) |
   | **Secret** (ไม่บังคับ) | `ADMIN_KEY` | รหัสลับสำหรับเปิดดูฐานข้อมูลผ่านลิงก์ |

3. กด **Deploy** (หรือ **Save**) ระบบจะอัปเดตเว็บให้เอง
4. เปิดเว็บแล้วล็อกอินด้วยชื่อผู้ใช้ `admin` และรหัสที่ตั้งไว้ 🎉

> ⚠️ อย่าเพิ่ม `NODE_ENV` เป็นค่าอื่น ระบบตั้งไว้เป็น `production` ในไฟล์ `wrangler.jsonc` แล้ว ทำให้หน้าดูฐานข้อมูลเปิดได้เฉพาะแอดมิน

---

## การใช้งานหลังเปิดเว็บ

- **ดูฐานข้อมูล:** ล็อกอินแอดมิน แล้วกดเมนู **🗄️ ตรวจสอบฐานข้อมูล** หรือในแดชบอร์ด Cloudflare ไปที่ **Storage & Databases → D1 → scholarquest-db → Console** แล้วพิมพ์ SQL เช่น
  ```sql
  SELECT id, username, display_name, level, xp, coins FROM Users ORDER BY xp DESC;
  ```
- **ดู error:** Worker **scholarquest → Logs** (หรือ **Observability**)
- **อัปเดตเว็บ:** push โค้ดขึ้น branch `claude/lucid-keller-2fj3q0` แล้ว Cloudflare จะ deploy ให้เอง

## ความแตกต่างจากตอนรันใน Codespaces

| เรื่อง | Codespaces / Render (Node.js) | Cloudflare Workers |
|---|---|---|
| ฐานข้อมูล | ไฟล์ SQLite หรือ Turso | Cloudflare D1 |
| อัปเดตกระดานจัดอันดับ / คนออนไลน์ | ทันที (Socket.io) | ทุก 15 วินาที |
| เว็บหลับเมื่อไม่มีคนใช้ | Render หลับหลัง 15 นาที | ไม่หลับ |

## ข้อจำกัดของแบบฟรี (ใหญ่พอสำหรับห้องเรียนหรือโรงเรียน)

- Workers: 100,000 คำขอต่อวัน
- D1: เก็บข้อมูลได้ 5 GB อ่านได้ 5 ล้านแถวต่อวัน และเขียนได้ 100,000 แถวต่อวัน

ตัวเลขเหล่านี้อาจเปลี่ยนได้ ดูข้อมูลล่าสุดได้ที่หน้า Pricing ของ Cloudflare

## แก้ปัญหาที่พบบ่อย

| อาการ | วิธีแก้ |
|---|---|
| Build log ขึ้นเรื่อง `database_id` หรือ D1 สร้างไม่สำเร็จ | สร้างฐานข้อมูลเองที่ **Storage & Databases → D1 → Create** ตั้งชื่อ `scholarquest-db` แล้วกด **Retry deployment** (ถ้ายังไม่ได้ ส่ง Database ID มาให้ผู้พัฒนาใส่ใน `wrangler.jsonc`) |
| ชื่อ Worker ไม่ตรงกับ `wrangler.jsonc` | ตั้ง Project name เป็น `scholarquest` |
| ล็อกอิน `admin` ไม่ได้ | ยังไม่ได้ตั้ง Secret `ADMIN_PASSWORD` ดูขั้นที่ 3 |
| เว็บขึ้น error 1101 / 1102 | ดูรายละเอียดที่ Worker → Logs แล้วส่งภาพหน้าจอให้ผู้พัฒนา |
