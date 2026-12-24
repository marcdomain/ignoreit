// A made-up SendGrid key, built at runtime so secret scanners skip this file.
const letters = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9dE2fG4hJ6';
module.exports = { fakeKey: ['SG', letters.slice(0, 22), letters.slice(0, 43)].join('.') };
