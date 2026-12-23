\getenv password MAIL_DB_PASSWORD
create role mail login password :'password';
create database mail owner mail;
