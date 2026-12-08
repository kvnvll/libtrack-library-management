const themeButton = document.querySelector('#theme');
export function themeLabel(){
  const theme=document.documentElement.dataset.theme;
  const dark=theme==='dark'||(!theme&&matchMedia('(prefers-color-scheme: dark)').matches);
  return dark?'Light mode':'Dark mode';
}
function setTheme(value) {
  if(value) document.documentElement.dataset.theme=value;
  if(themeButton) themeButton.textContent=themeLabel();
}
setTheme(localStorage.getItem('libtrack-theme'));
export function toggleTheme(){
  const next=themeLabel()==='Light mode'?'light':'dark';
  localStorage.setItem('libtrack-theme',next);
  setTheme(next);
}
themeButton?.addEventListener('click',toggleTheme);
