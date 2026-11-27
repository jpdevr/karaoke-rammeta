import { Star } from 'lucide-react'

const starScores = [20, 40, 60, 80, 90]

export function Stars({ score, large = false }: { score: number | null; large?: boolean }) {
  const count = score === null ? 0 : starScores.filter((limit) => score >= limit).length

  return (
    <span className={`stars${large ? ' stars--large' : ''}`} aria-label={`${count} de 5 estrelas`} role="img">
      {starScores.map((limit, index) => (
        <Star
          key={limit}
          aria-hidden="true"
          className={score === 100 && index === 2 ? 'star-perfect' : index < count ? 'star-filled' : 'star-empty'}
          strokeWidth={1.65}
        />
      ))}
    </span>
  )
}
