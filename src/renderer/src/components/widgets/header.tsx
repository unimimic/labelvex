import type { JSX } from 'react'
const Header = ({
  children,
  name
}: {
  children: null | JSX.Element | JSX.Element[]
  name: string
}): JSX.Element => {
  return (
    <div className="p-1 flex border">
      <div className=" font-bold flex-none flex justify-end items-center">{name}</div>
      <div className="flex-1 text-right flex justify-end items-center">{children}</div>
    </div>
  )
}

export default Header
