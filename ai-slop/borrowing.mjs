export const books = [
  { id: 1, title: 'Pride and Prejudice', author: 'Jane Austen', available: 3 },
  { id: 2, title: 'The Time Machine', author: 'H. G. Wells', available: 2 }
];

export function borrow(book, borrower, loans) {
  if (!book || book.available < 1) throw new Error('Book unavailable');
  if (!borrower.trim()) throw new Error('Enter a borrower name');
  const loan = { id: Date.now(), bookId: book.id, borrower, due: Date.now() + 7 * 86400000 };
  book.available--;
  loans.push(loan);
  return loan;
}

export function returnBook(id, books, loans) {
  const index = loans.findIndex(loan => loan.id === id);
  if (index < 0) return;
  const [loan] = loans.splice(index, 1);
  books.find(book => book.id === loan.bookId).available++;
}
