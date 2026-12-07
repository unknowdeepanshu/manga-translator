import type { ReactNode } from 'react'

export function PageHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  )
}

export function ApiNotice({ error, success }: { error?: string; success?: string }) {
  if (error) return <div className="notice notice-error">{error}</div>
  if (success) return <div className="notice notice-success">{success}</div>
  return null
}

export function LoadingState({ label }: { label: string }) {
  return <div className="loading-state"><span className="spin" />{label}</div>
}
