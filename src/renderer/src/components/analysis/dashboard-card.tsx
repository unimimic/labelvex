import React from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'

interface DashboardCardProps {
  title: string
  value: string | number
  description: string
  icon?: React.ReactNode // icon 是可選的
}

const DashboardCard: React.FC<DashboardCardProps> = ({ title, value, description, icon }) => {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {icon && ( // 只有當icon被傳入時，才會渲染這個div
          <div className="h-4 w-4 text-muted-foreground">{icon}</div>
        )}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value}</div>
        <p className="text-xs text-muted-foreground">{description}</p>
      </CardContent>
    </Card>
  )
}

export default DashboardCard
