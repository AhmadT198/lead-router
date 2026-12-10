export const metadata = { title: "Lead Router", description: "Every inquiry, qualified and in your CRM. Never lost, never twice." };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
