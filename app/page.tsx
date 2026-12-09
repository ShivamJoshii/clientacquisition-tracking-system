import { redirect } from 'next/navigation'
import { home, requireRep } from '@/lib/auth'

export default async function Home() {
  const { rep } = await requireRep()
  redirect(home(rep))
}
