import React from 'react';

interface CardProps {
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
}

export const Card: React.FC<CardProps> = ({ children, className = '', onClick }) => {
  return (
    <div
      onClick={onClick}
      className={`bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-lg p-5 ${className}`}
    >
      {children}
    </div>
  );
};
