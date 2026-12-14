# Stockify

ระบบบริหารคลังสินค้า: รับเข้า โอนย้าย ผลิต จ่ายออก และสิทธิ์เมนูของพนักงาน

## คำสั่ง

```bash
npm run dev          # เซิร์ฟเวอร์พัฒนา ที่พอร์ต 3000
npm run verify       # lint, typecheck, unit test, build
npm test             # unit test
npm run test:e2e     # เทสเบราว์เซอร์
```

ต้องใช้ Node.js 20.9 ขึ้นไป ตัวแปรสภาพแวดล้อมดูจาก `.env.example`

## เอกสาร

- [สารบัญเอกสาร](docs/README.md)
- [มาตรฐานชื่อไฟล์](docs/standards/naming-conventions.md)
- [ตั้งค่า Supabase สำหรับ staging](docs/standards/supabase-staging-setup.md)
- [เทส E2E](docs/standards/e2e-testing.md)
- [คู่มือผู้ใช้](docs/user-manual/README.md)
