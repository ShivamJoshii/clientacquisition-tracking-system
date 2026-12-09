import { redirect } from 'next/navigation'
import { HOME, requireRep } from '@/lib/auth'

export default async function Home() {
  const { rep } = await requireRep()
  redirect(HOME[rep.role])
}
